# NE3XS — System Architecture Specification

**Governing Spec:** `docs/MASTER_SPEC.md`  
**Scope:** Hybrid Server + Local-First Client + WebRTC P2P Topology, Conversation DAG, Heterogeneous Intelligence Abstraction (Phase 1–5), Transport Fallback, Storage Budget, and Fail-Safe Operations.

---

## 1. High-Level Hybrid Topology

NE3XS splits responsibilities cleanly across three planes to keep server storage well below ChatGPT Sites' **10 GB limit** while delivering low-latency, privacy-preserving human (and future AI) inference:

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
                   | SQL (ACID, Row Locks)
                   v
+-----------------------------------+
|  POSTGRESQL (Short-Term Server)   |
|  - Users, Passkeys, Sessions      |
|  - Wallets, Append-Only Ledger    |
|  - Active Prompts (TTL 24h-168h)  |
|  - Assignments, Responses, Queue  |
|  - Reports, Blocks, Audit Logs    |
|  - ZERO Persistent Media Blobs    |
+-----------------------------------+
```

### Plane Separation Rules
1. **Control & Economic Plane (Server-Authoritative):** Authentication, EMP wallets/ledger, routing assignments, reputation, rate limits, feature flags, blocks, and reports live exclusively on the server.
2. **Long-Term Memory Plane (Client Local-First):** The user's personal conversation DAG, prompt drafts, received responses, and user-saved P2P media reside long-term in **IndexedDB** and **OPFS** on the user's device. When a prompt expires on the server (default 24h), the server purges its short-term payload while the client retains its local archive.
3. **Media Plane (Peer-to-Peer WebRTC):** Images, files, audio/video clips, and live calls flow directly between peers via WebRTC (or via a stateless TURN relay when `TURN-only` privacy mode is enabled or NAT traversal requires it). The server relays only tiny ephemeral SDP/ICE JSON packets (TTL 60 seconds).

---

## 2. Conversation DAG & Variable Context Window Model

Unlike linear chat arrays, NE3XS models conversations as a **Directed Acyclic Graph (DAG)** because a single prompt can receive **One-to-Many** responses from multiple humans (and future AI providers).

### 2.1 Node Types
- **`PromptNode`**: Submitted by an asker. Contains `prompt_id`, `conversation_id`, `parent_node_id` (nullable for root), `context_snapshot` (explicit ordered array of up to $K$ prior message snapshots chosen by the asker), `body_text`, `routing_config`, `inference_mode`, `ttl_expires_at`.
- **`ResponseNode`**: Submitted by a routed responder (or future AI provider). References `prompt_id`, `responder_alias` (ephemeral per-prompt ID), `sequence_no` (supports consecutive burst replies `1, 2, 3...` from the same responder), `body_text`, `rating`, `mining_awarded`.

### 2.2 Variable Context Window Rules
- When composing a follow-up prompt from any branch in the DAG, the asker's UI defaults to attaching the linear ancestor chain up to `8` messages, and allows the user to toggle any messages in the conversation up to `default_max_context = 32` messages (expandable to `64` via EMP sink) and `max_context_bytes = 32,768` UTF-8 bytes (expandable to `65,536` via EMP).
- **Context Freezing:** Because the server purges expired prompts after TTL, each new prompt stores a compact, immutable **context snapshot** (redacted of any persistent user IDs, retaining only role `asker`/`responder`, ephemeral alias, and text) for the duration of that new prompt's TTL so routed responders can read the exact selected context even if ancestor prompts have expired on the server.
- **No Auto-Forwarded Media:** Historical P2P media attachments are **never** automatically included in future context snapshots.

---

## 3. Local-First Synchronization Protocol

1. **Write-Through on Creation:** When an asker submits a prompt or receives a response, the client persists the node into IndexedDB immediately upon server `201`/`200` confirmation.
2. **Delta Sync:** On login or tab focus, the client calls `GET /api/sync/events?cursor=<last_event_id>` to pull any new responses, ratings, or EMP updates that occurred while offline.
3. **Graceful Server Expiry:** When the server's GC purges a prompt past `expires_at`, the server marks/deletes the transient prompt text, while client IndexedDB flips the local record's `server_status` to `archived_local_only`. Users can continue reading, searching, exporting (JSON/Markdown), or branching new prompts from local history (by sending a fresh `context_snapshot` with the new prompt).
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

**Phase 1 Guardrail:** While `FF_AI_INFERENCE_PROVIDERS=false`, any API request specifying `ai`, `hybrid`, or `auto` either rejects cleanly with `400 FEATURE_DISABLED` (for explicit `ai`/`hybrid`) or transparently resolves `auto` → `human`.

---

## 5. Realtime Transport & ChatGPT Sites Fallback Architecture

ChatGPT Sites may restrict persistent WebSocket upgrades. NE3XS implements a **Transport Abstraction Layer** with automatic negotiation (`TRANSPORT_MODE=auto`):

1. **Primary (if PoC confirms support):** WebSocket (`/api/realtime/ws`) or Server-Sent Events (`/api/realtime/sse`) for push delivery of:
   - Incoming routed prompts (Answer mode)
   - Incoming responses to active prompts (Ask mode)
   - EMP wallet updates
   - Ephemeral WebRTC signaling packets
2. **Automatic Fallback (Guaranteed Baseline):** **Adaptive HTTP Polling** (`GET /api/sync/events?cursor=...`):
   - Active tab with pending prompt or open WebRTC negotiation: `1,500ms–2,000ms` interval.
   - Idle active tab: exponential backoff up to `10,000ms–15,000ms`.
   - Backgrounded tab (`document.visibilityState === 'hidden'`): `30,000ms` (or paused until focus).
   - Server returns `X-Poll-Interval-Ms` header so the backend can dynamically throttle polling frequency under high load.

---

## 6. Storage Budget (10 GB Ceiling) & Garbage Collection

To guarantee autonomous longevity within ChatGPT Sites' **10 GB** persistent DB limit:

| Storage Watermark | Threshold | Automated System Action |
|---|---|---|
| **Normal** | `< 70%` (`< 7.0 GiB`) | Standard operation; GC runs every 15 minutes. |
| **Warning** | `70%–80%` (`7.0–8.0 GiB`) | Emit critical anomaly alert; shorten default TTL for new non-extended prompts to `12h`; run aggressive GC on expired prompts & resolved signaling rows. |
| **Soft Cap** | `80%–90%` (`8.0–9.0 GiB`) | Trim old `audit_logs` / `routing_events` older than 30 days (never deleting active `ledger_entries` or open `reports`); reduce max context payload for non-EMP-boosted prompts. |
| **Hard Cap** | `>= 90%` (`>= 9.0 GiB`) | Trip `FF_MAINTENANCE_READONLY` for new prompt creation while keeping wallet reads, local history sync, and GC active; fire urgent anomaly alert. |

### Garbage Collection Schedule (Idempotent Worker / Opportunistic Cron)
Every 15 minutes (and opportunistically triggered on low-traffic requests if external cron is unavailable on ChatGPT Sites):
1. Purge `signaling_messages` older than `60 seconds`.
2. Expire `prompt_assignments` past response-offer timeout and trigger next routing wave if prompt is still open.
3. Mark `prompts` past `expires_at` as `expired`, refund any unreleased escrowed bounties atomically (`docs/EMP_PROTOCOL.md`), and delete transient `context_snapshot` & `body_text` for prompts expired `> 24h` ago (grace window for offline client delta-sync).
4. Delete expired `sessions` and used `webauthn_challenges` older than `10 minutes`.

---

## 7. Fail-Safe & Circuit-Breaker Design ("Build Once, Operate Autonomously")

Every subsystem is isolated behind database-backed `feature_flags` (cached in-memory for 5 seconds, overridden by env emergency kill switches):
- **Media Failure:** If TURN/STUN or signaling misbehaves, disable `FF_MEDIA_*` without affecting text chat or EMP.
- **Routing Anomaly:** If dispatch error rate exceeds threshold, gracefully fall back to simple FIFO broadcast queue with strict rate limits.
- **Ledger Integrity Anomaly:** If an automated periodic invariant check (`SUM(ledger_entries.delta_micro_emp) != 0` or negative balance detected) ever fails, **immediately trip `FF_EMP_MUTATIONS_PAUSED=true`** and fire a critical anomaly alert—protecting economic integrity until Dots/owner inspects.
