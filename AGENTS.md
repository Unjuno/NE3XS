# AGENTS.md — Operational Runbook & Guardrails for Dots and AI Coding Agents

This file governs all autonomous and assisted implementation, testing, deployment, and maintenance work performed on **NE3XS** (`Unjuno/NE3XS`).

---

## 0. Current owner-directed product baseline (2026-12-27)

Before planning or optimizing, read `docs/PRODUCT_BASELINE-2026-12-27.md`. It records the latest owner-directed product scope and optimization objective, separately from implementation choices. Explicitly reconcile conflicts with legacy specifications before runtime changes; do not silently revive obsolete features, alter economic rules, or weaken any safety, ledger, privacy, budget or release gate. This documentation update alone does not authorize deployment.

---

## 1. Authority & Source of Truth Hierarchy

When resolving any ambiguity during implementation, follow this strict precedence:
1. `docs/PRODUCT_BASELINE-2026-12-27.md` (latest owner-directed product scope; only for explicit product decisions) and `docs/SPEC_RECONCILIATION-2026-12-28.md` (conflict matrix and release blockers). Safety, privacy, ledger, economic and release gates remain binding; unresolved conflicts are not permission to change behavior.
2. `docs/MASTER_SPEC.md` (legacy engineering requirements & acceptance gates, subject to the explicit scope reconciliation)
3. Domain protocol specifications:
   - `docs/EMP_PROTOCOL.md` (Economy & ledger invariants)
   - `docs/ROUTING_PROTOCOL.md` (Routing & load control)
   - `docs/SECURITY.md` (Auth, anonymity, moderation, secrets)
   - `docs/P2P_MEDIA_PROTOCOL.md` (WebRTC P2P & feature flags)
   - `docs/API_SPEC.md` (HTTP/realtime/signaling contracts)
   - `docs/DATABASE_SCHEMA.md` & `migrations/0001_initial_schema.sql` (Data model)
   - `docs/ARCHITECTURE.md` & `docs/DEPLOYMENT.md` (Infra, ChatGPT Sites PoC, operations)
   - `docs/SPEC_INSPECTION_CHECKLIST.md` & `scripts/verify_spec.py` (Inspection matrix, SQL audits & automated verifier)
4. Existing verified tests in `tests/` (evidence, not authority to change product or safety rules).

If a specification conflict is discovered, **do not silently guess**—document the conflict, propose a spec PR, or pause with status `UNCERTAIN`.

---

## 2. Mandatory Pre-Build Gate: ChatGPT Sites 8-Item PoC

Before building the full UI and feature set, **you MUST execute and record results for the 8-item PoC** defined in `docs/DEPLOYMENT.md` Section 2 on the actual ChatGPT Sites runtime:
1. **Persistent Shared Database** (multi-request read/write survival across restarts)
2. **Passkey Auth & Session Cookies** (`WebAuthn / FIDO2` + `Secure; HttpOnly; SameSite=Lax`)
3. **Atomic EMP Ledger Transaction** (concurrent debit/mint race-condition test; zero negative balances)
4. **Realtime Delivery / Fallback Transport** (WebSocket or SSE; if unsupported by platform, verify adaptive HTTP long/short polling fallback)
5. **WebRTC Signaling Relay** (SDP offer/answer + ICE candidate exchange between two independent clients)
6. **WebRTC DataChannel Transfer** (chunked binary image/file transfer with SHA-256 integrity check)
7. **STUN / TURN Connectivity** (NAT traversal across distinct networks; TURN-only relay verification)
8. **Public URL & Custom Domain Binding** (`ne3xs.com` HTTPS origin matching WebAuthn `RP_ID`)

If any PoC item fails on ChatGPT Sites, apply the documented fallback in `docs/ARCHITECTURE.md` (e.g., HTTP polling if WebSocket is unavailable; Feature Flag off for media if TURN/signaling is restricted) and log the result. Never fabricate a `PASS`.

---

## 3. Hard System Invariants (Never Violate)

Every commit and deployment MUST preserve all of the following invariants:

1. **Zero Negative Balances:** `wallets.available_micro_emp >= 0` and `wallets.reserved_micro_emp >= 0` at all times, enforced by database `CHECK` constraints and row-level locking (`SELECT ... FOR UPDATE`).
2. **Server-Authoritative EMP:** Clients MUST NEVER mint, credit, or directly mutate EMP balances. All EMP state changes occur exclusively inside server-side ACID transactions with idempotency keys.
3. **Append-Only Double-Entry Ledger:** `ledger_entries` rows are immutable (`UPDATE` and `DELETE` forbidden in application code). Every balance change produces balanced ledger entries summing to zero across system/user accounts.
4. **Single-Mint Rule:** A response (`responses.id`) can trigger Controlled Mining **at most once** (`UNIQUE (response_id)` on mining ledger/award record), strictly capped at `50_000_000` micro-EMP (50.000000 EMP).
5. **Zero Real Money / Zero Paid Auto-Scaling:** Never introduce fiat payment SDKs, crypto wallets, ad networks, or paid auto-scaling cloud resources.
6. **No indefinite server media storage.** The owner authorizes only the existing time-limited encrypted image/audio delivery path, including when the sender is offline (2026-12-28, see the product baseline). Allow staged ciphertext for 900 s, then attached access until the earlier of post expiry and 24 h from attachment. Keep the current format and size limits, authenticated access checks, isolation, revocation, key invalidation and cleanup/retry. No public object access, plaintext storage, retention extension, other media or general file service. Formally submitted moderation evidence remains subject to the separate limits in `docs/SECURITY.md`.
7. **No AI Surveillance or Banned-Word Filters:** Do not add automated LLM content moderation, keyword blacklists, or proactive admin chat-reading endpoints. Moderation is strictly **post-report** (`reports` workflow), while preserving anti-spam, rate limiting, and anti-EMP-farming checks.
8. **Per-Prompt Ephemeral Anonymity:** Never leak persistent `user_id`, `credential_id`, or cross-prompt responder identities to other users' API responses or client payloads.
9. **Participant Isolation:** Non-participants cannot read prompts, context payloads, responses, or WebRTC signaling messages they are not authorized for.
10. **Public Repo Secret Hygiene:** Never commit `.env`, API keys, WebAuthn private keys, HMAC salts, TURN credentials, Porkbun API keys, admin tokens, or real user data.

---

## 4. Dots Autonomous Maintenance Boundaries

When operating in post-launch maintenance mode (`Build Once, Operate Autonomously`):
- **Allowed:** Automated health checks, dependency security patches (with full test suite green), circuit-breaker toggling via `feature_flags`, TTL garbage collection verification, bug fixes verified in staging/test before release.
- **Strictly Forbidden:**
  - Direct manual `UPDATE`/`DELETE` on `wallets` or `ledger_entries`.
  - Deploying untested schema migrations or skipping regression tests.
  - Disabling rate limits, WebAuthn origin checks, or age-gate enforcement.
  - Enabling paid third-party APIs or auto-scaling tiers without explicit owner approval.

---

## 5. Verification & Completion Reporting Protocol

Classify every build or milestone strictly as:
- **`PASS`**: `python3 scripts/verify_spec.py` exits `0`, all automated unit/integration/concurrency tests pass, **AND** real multi-user E2E verification (at least 2 independent Passkey accounts on separate browser contexts) succeeds on the deployed environment.
- **`FAIL`**: Any invariant, build check, security check, or E2E test fails.
- **`UNCERTAIN`**: Technical build passes, but external gates remain unverified (e.g., legal review of Telecommunications Business Act / Payment Services Act / APPI, `NE3XS` trademark clearance, or unexecuted live-network PoC items).

Never report `PASS` from mocked tests alone. Always list exact commands executed, test counts, and any remaining `UNCERTAIN` items.
