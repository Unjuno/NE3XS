# NE3XS — System Architecture Specification

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Governing Spec:** `docs/MASTER_SPEC.md`  
**Scope:** Hybrid Server + Local-First Client + WebRTC P2P Topology, Conversation DAG, Heterogeneous Intelligence Abstraction (Phase 1–5), Transport Fallback, Storage Budget, Single-Flight GC, and Fail-Safe Operations.

---

## 1. High-Level Hybrid Topology

**Current attachment path.** The Worker encrypts staged JPEG and WAV parts for R2 and records their metadata, expiry and server-side key in D1. A successful post binds the parts to the prompt or reply. The [attachment API](API_SPEC.md#51-current-attachment-delivery) checks the recipient on each request. The sender may already be offline. Expiry blocks new reads immediately, with physical cleanup and retries performed separately.

### Historical topology with optional WebRTC

```text
+-------------------------------------------------------------------+
|                     CLIENT (Browser / PWA)                        |
|  - Next.js / React UI (Ask / Answer / Idle modes)                 |
|  - WebAuthn Passkey Authenticator                                 |
|  - Local-First Store: IndexedDB (DAG history) + OPFS (P2P media)  |
|  - WebRTC Engine (DataChannel + MediaStream, Feature-Flagged)     |
+------------------+-----------------------------+------------------+
                   | HTTPS REST + Realtime/Poll  | DTLS-SRTP / SCTP
                   | (Text, Routing, EMP, Signal)| (P2P Media ONLY)
                   v                             v
+-----------------------------------+   +---------------------------+
|      NE3XS APPLICATION SERVER     |   |   PEER CLIENT (Browser)   |
|  - Auth & Session Controller      |   |  (via STUN / optional     |
|  - Adaptive Parallel Router       |   |   TURN-only relay)        |
|  - EMP Ledger Engine (ACID)       |   +---------------------------+
|  - Ephemeral Signaling Relay      |
|  - Heterogeneous Provider Router  |
|  - Circuit Breakers & GC Worker   |
+------------------+----------------+
                   | SQL (ACID, Row Locks, Zero-Redis Rate Limits)
                   v
+-----------------------------------+
|  POSTGRESQL (Short-Term Server)   |
|  - Users, Passkeys, Sessions      |
|  - Wallets, Append-Only Ledger    |
|  - Active Prompts (TTL 24h-168h)  |
|  - Assignments, Responses, Queue  |
|  - user_events (24h TTL cursor)   |
|  - rate_limit_buckets, Audit Logs |
|  - ZERO Persistent Media Blobs    |
+-----------------------------------+
```

### Plane Separation Rules
1. **Control & Economic Plane (Server-Authoritative):** Authentication, EMP wallets/ledger, routing assignments, reputation, PostgreSQL-native rate limits (`rate_limit_buckets`), feature flags, blocks, and reports live exclusively on the server.
2. **Long-Term Memory Plane (Client Local-First):** The user's personal conversation DAG, prompt drafts, received responses, and user-saved P2P media reside long-term in **IndexedDB** and **OPFS** on the user's device. When a prompt expires on the server (default 24h), the server purges its short-term payload while the client retains its local archive.
3. **Historical media plane (peer-to-peer WebRTC).** Images, files, audio/video clips, and live calls flow directly between peers via WebRTC (or via a stateless TURN relay when `TURN-only` privacy mode is enabled or NAT traversal requires it). The server relays only tiny ephemeral SDP/ICE JSON packets (`<= 16 KiB`, TTL `60 seconds`).

---

## 2. Conversation DAG & Variable Context Window Model

Unlike linear chat arrays, NE3XS models conversations as a **Directed Acyclic Graph (DAG)** because a single prompt can receive **One-to-Many** responses from multiple humans (and future AI providers).

### 2.1 Node Types
- **`PromptNode`**: Submitted by an asker. Contains `prompt_id`, `conversation_id`, `parent_node_id` (nullable for root), `context_snapshot` (explicit ordered array of up to $K$ prior message snapshots chosen by the asker), `body_text` (`<= 16,384` UTF-8 bytes), `routing_config`, `inference_mode`, `ttl_expires_at`.
- **`ResponseNode`**: Submitted by a routed responder (or future AI provider). References `prompt_id`, `responder_alias` (ephemeral per-prompt ID), `sequence_no` (`1..10`, supports consecutive burst replies from the same responder), `body_text` (`<= 16,384` UTF-8 bytes), `rating`, `mining_awarded`.

### 2.2 Variable Context Window Rules
- When composing a follow-up prompt from any branch in the DAG, the asker's UI defaults to attaching the linear ancestor chain up to `8` messages, and allows the user to toggle any messages in the conversation up to `default_max_context = 32` messages (expandable to `64` via EMP sink) and `max_context_bytes = 32,768` UTF-8 bytes (expandable to `65,536` via EMP).
- **Context Freezing:** Each new prompt stores a compact, immutable **context snapshot** (redacted of any persistent user IDs, retaining only role `asker`/`responder`, ephemeral alias, and text) for the duration of that new prompt's TTL so routed responders can read the exact selected context even if ancestor prompts have expired on the server.
- **No Auto-Forwarded Media:** Historical P2P media attachments are **never** automatically included in future context snapshots.

---

## 3. Local-First Synchronization Protocol (Monotonic Cursor)

1. **Write-Through on Creation:** When an asker submits a prompt or receives a response, the client persists the node into IndexedDB immediately upon server `201`/`200` confirmation.
2. **Zero-Gap Delta Sync (`user_events`):** On login or tab focus, the client calls `GET /api/sync/events?cursor=<last_event_id>` using the strictly monotonic integer `user_events.id` (`BIGSERIAL`, 24h TTL)—eliminating missed events caused by out-of-order concurrent transaction timestamps.
3. **Graceful Server Expiry:** When the server's GC purges a prompt past `expires_at + 24h` sync grace, client IndexedDB flips the local record's `server_status` to `archived_local_only`. Users can continue reading, searching, exporting (JSON/Markdown), or branching new prompts from local history.
4. **Device Portability:** Because NE3XS is passwordless and local-first, the UI provides an encrypted local backup Export/Import (JSON bundle, optional user-chosen passphrase using WebCrypto AES-GCM) so users can move local history between devices without storing archives on NE3XS servers.

---

## 4. Heterogeneous Intelligence Network Abstraction (Phase 1–5)

Although **Phase 1 launches with Human responders only**, the backend MUST implement a clean `InferenceProvider` interface from Day 1 so Phases 2–5 plug in without schema rewrites.

```typescript
export type InferenceMode = 'human' | 'ai' | 'hybrid' | 'auto';

export interface InferenceDispatchRequest {
  promptId: string;
  inferenceMode: InferenceMode;
  routingMode: 'unicast' | 'multicast' | 'broadcast' | 'adaptive';
  targetLanguage: string;
  expertiseTags: string[];
  contextMessages: Array<{ role: 'asker' | 'responder'; alias: string; text: string }>;
  promptText: string;
  priorityScore: number;
}

export interface InferenceProvider {
  readonly providerType: 'human' | 'ai';
  readonly providerId: string;
  canAccept(req: InferenceDispatchRequest): Promise<boolean>;
  dispatch(req: InferenceDispatchRequest): Promise<{ dispatchedCount: number }>;
}
```

### Evolutionary Rollout Phases
| Phase | Active Providers | Feature Flag | Behavior |
|---|---|---|---|
| **Phase 1 (Launch)** | `HumanMoEProvider` only | `FF_AI_INFERENCE_PROVIDERS=false` | All prompts routed to human responders via Adaptive Parallel Router. |
| **Phase 2** | Human + Lightweight AI | `FF_AI_INFERENCE_PROVIDERS=true` | Optional fast AI fallback or draft assist when human queue latency exceeds threshold. |
| **Phase 3** | Human + Frontier AI | `FF_AI_INFERENCE_PROVIDERS=true` | High-capability AI providers funded sustainably (outside free-tier auto-scale). |
| **Phase 4** | Hybrid Parallel | `FF_AI_INFERENCE_PROVIDERS=true` | Simultaneous Human + AI responses presented side-by-side in the same DAG turn. |
| **Phase 5** | Autonomous Hybrid (`auto`) | `FF_AI_INFERENCE_PROVIDERS=true` | Router dynamically allocates between human and AI providers by task type, latency, and EMP priority. |

**Phase 1 Guardrail:** While `FF_AI_INFERENCE_PROVIDERS=false`, any API request specifying `ai` or `hybrid` rejects cleanly with `403 FEATURE_DISABLED`; `auto` transparently resolves to `human`.

---

## 5. Realtime Transport & ChatGPT Sites Fallback Architecture

ChatGPT Sites may restrict persistent WebSocket upgrades. NE3XS implements a **Transport Abstraction Layer** with automatic negotiation (`TRANSPORT_MODE=auto`):

1. **Primary (if PoC confirms support):** WebSocket (`/api/realtime/ws`) or Server-Sent Events (`/api/realtime/sse`) for push delivery of `user_events`.
2. **Automatic Fallback (Guaranteed Baseline):** **Adaptive HTTP Polling** (`GET /api/sync/events?cursor=<last_event_id>`):
   - Active tab with pending prompt or open WebRTC negotiation: `1,500ms–2,000ms` interval.
   - Idle active tab: exponential backoff up to `10,000ms–15,000ms`.
   - Backgrounded tab (`document.visibilityState === 'hidden'`): `30,000ms` (or paused until focus).
   - Server returns `X-Poll-Interval-Ms` header so the backend can dynamically throttle polling frequency under high load.

---

## 6. Storage Budget (10 GB Ceiling) & Single-Flight Opportunistic GC

To guarantee autonomous longevity within ChatGPT Sites' **10 GB** persistent DB limit—even if the runtime provides no external cron daemon:

| Storage Watermark | Threshold | Automated System Action |
|---|---|---|
| **Normal** | `< 70%` (`< 7.0 GiB`) | Standard operation; GC runs every 15 minutes. |
| **Warning** | `70%–80%` (`7.0–8.0 GiB`) | Emit critical anomaly alert; shorten default TTL for new non-extended prompts to `12h`; run aggressive GC. |
| **Soft Cap** | `80%–90%` (`8.0–9.0 GiB`) | Trim old `audit_logs` older than 30 days (never deleting active `ledger_entries` or open `reports`); reduce max context payload for non-EMP-boosted prompts. |
| **Hard Cap** | `>= 90%` (`>= 9.0 GiB`) | Trip `FF_MAINTENANCE_READONLY` for new prompt creation while keeping wallet reads, local history sync, and GC active; fire urgent anomaly alert. |

### Single-Flight Opportunistic GC & Wave-Expansion Scheduler
Because serverless/request-driven environments may lack cron, GC and adaptive wave expansion are triggered either by `POST /api/internal/gc` OR opportunistically on incoming requests using an **atomic DB lease** (`system_config.key = 'gc_lease'`):
- Acquire lease atomically via `UPDATE system_config SET value = ... WHERE key = 'gc_lease' AND (value->>'lease_until')::timestamptz < NOW() RETURNING key`.
- If 0 rows returned, another worker holds the lease—skip immediately (zero thundering-herd DB load).
- Lease holder executes in bounded batches:
  1. Purge `signaling_messages` older than `60s`, `user_events` older than `24h`, expired `rate_limit_buckets`, expired `idempotency_keys`, expired `sessions`, and `webauthn_challenges` older than `10m`.
  2. Expire timed-out `prompt_assignments` and dispatch next adaptive wave for due `prompts` (`next_wave_at <= NOW()`).
  3. Mark `prompts` past `expires_at` as `expired`, refund unreleased `bounty_escrows` atomically (`docs/EMP_PROTOCOL.md`), and purge `body_text` & `context_snapshot` for prompts expired `> 24h` ago.
  4. Recompute supply-demand factor $D$ and run ledger zero-sum invariant verification.

---

## 7. Fail-Safe & Circuit-Breaker Design ("Build Once, Operate Autonomously")

Every subsystem is isolated behind database-backed `feature_flags` (cached in-memory for 5 seconds, overridden by env emergency kill switches):
- **Media Failure:** If TURN/STUN or signaling misbehaves, disable `FF_MEDIA_*` without affecting text chat or EMP.
- **Routing Anomaly:** If dispatch error rate exceeds threshold, gracefully fall back to simple FIFO queue with strict rate limits.
- **Ledger Integrity Anomaly:** If the periodic invariant check (`SUM(ledger_entries.delta_micro_emp) != 0` per `tx_id`, or negative balance detected) ever fails, **immediately trip `FF_EMP_MUTATIONS_PAUSED=true`** and fire a critical anomaly alert—protecting economic integrity until Dots/owner inspects.
