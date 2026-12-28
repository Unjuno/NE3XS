# NE3XS — Testing & Acceptance Verification Matrix

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Governing Spec:** `docs/MASTER_SPEC.md` §7, `AGENTS.md` §5  
**Rule:** Mocks alone are NEVER sufficient for `PASS`. Every category below must be green before reporting milestone completion.

---

## 1. Unit Tests (`tests/unit/`)

| ID | Target | Assertion |
|---|---|---|
| `U-01` | EMP Controlled Mining formula | Matches all 5 exact integer `micro-EMP` test vectors in `docs/EMP_PROTOCOL.md` §2.3. |
| `U-02` | EMP Supply-Demand factor $D$ | Verifies clamping strictly to `[0.5, 2.0]` for $\rho \in \{0, 0.5, 1.0, 3.0, 100\}$. |
| `U-03` | Ephemeral Alias HMAC | Same `(prompt_id, user_id)` produces identical `Human #XXXX`; distinct `prompt_id` produces unlinkable alias; collision appends `-2`. |
| `U-04` | Human-MoE Scorer | Verifies Bayesian smoothing ($\mu_0=3.5, m=5$), tag Jaccard similarity, load headroom, and exploration slot reservation when wave $n \ge 3$. |
| `U-05` | Context Window Validator | Rejects `> 32` messages (or `> 64` with EMP expansion) and oversized UTF-8 byte payloads; strips any media references. |
| `U-06` | WebRTC Chunk Framer | Splits `1 MiB` buffer into `16 KiB` chunks, reassembles cleanly, verifies SHA-256 match, and detects 1-bit corruption. |
| `U-07` | Presence Heartbeat Filter | Excludes responders in `mode = 'answer'` whose `last_seen_at` is older than `45 seconds`. |

---

## 2. Concurrency & Ledger Invariant Tests (`tests/concurrency/`)

| ID | Scenario | Pass Criterion |
|---|---|---|
| `C-01` | 20 concurrent EMP spend requests against a `10 EMP` wallet | Final `available_micro_emp >= 0`, exact count of successes, zero negative balances, `SUM(delta_micro_emp) = 0` per `tx_id`. |
| `C-02` | 10 concurrent `POST /api/responses/:id/rate` (`rating=5`) on the same response | Exactly **1** row inserted in `mining_awards`; responder credited **once**; duplicate calls return idempotent or already-rated status. |
| `C-03` | Simultaneous bidirectional direct tips (`A -> B` and `B -> A`) | Zero SQL deadlocks (verifies ascending `user_id` lock ordering). |
| `C-04` | Concurrent bounty release + prompt expiry GC | Escrow `released_micro_emp + refunded_micro_emp == total_micro_emp` strictly; `wallets.reserved_micro_emp` matches open escrows. |
| `C-05` | Concurrent event inserts + `GET /api/sync/events?cursor=...` | Monotonic `user_events.id` cursor delivers 100% of events with zero gaps or duplicates. |
| `C-06` | 10 concurrent opportunistic GC triggers | Atomic `system_config.gc_lease` allows exactly **1** worker to execute GC while 9 skip cleanly. |

---

## 3. Security & Isolation Tests (`tests/security/`)

| ID | Scenario | Pass Criterion |
|---|---|---|
| `S-01` | Non-participant reads `GET /api/prompts/:id` or posts `/api/rtc/signal` | Returns `403 FORBIDDEN` or `404 NOT_FOUND`; zero data leaked. |
| `S-02` | Peer JSON inspection across all Ask/Answer/Signaling endpoints | Zero occurrences of another user's persistent `user_id` UUID or `credential_id`. |
| `S-03` | Missing `X-NE3XS-Client: 1` or mismatched `Origin` on `POST` | Rejected with `403 FORBIDDEN`. |
| `S-04` | Signup with `ageConfirmed: false` or tampered challenge | Rejected with `403 AGE_GATE_REQUIRED`; zero DB rows created. |
| `S-05` | Signaling request while `FF_MEDIA_IMAGE_P2P=false` or payload `> 16 KiB` | Rejected with `403 FEATURE_DISABLED` / `400 VALIDATION_ERROR`. |
| `S-06` | Reciprocal mining farm (`A <-> B` > 3 ratings in 24h) | Rating saved, `awarded_micro_emp = 0`, `cap_reason = 'PAIRWISE_CAP_REACHED'`. |
| `S-07` | Anti-Sybil Transfer Gate on brand-new account (`< 24h`, 0 mined) | Utility sink (e.g., Priority Tier 1) succeeds; `bounty_reserve` / `direct_tip` returns `403 TRANSFER_GATE_LOCKED`. |
| `S-08` | Starter-grant subnet cap (3rd signup from same `/24` within 24h) | Signup succeeds cleanly with `0 EMP` starter grant (no error, no Sybil grant farming). |

---

## 4. Real Multi-User Live E2E Verification (`tests/e2e/`)

Executed against the live deployed environment using **two independent Passkey accounts** (Account A and Account B) in isolated browser contexts:
1. Both accounts complete 18+ onboarding + Passkey registration and receive `20.00 EMP` starter grant.
2. Account A verifies Anti-Sybil Transfer Gate rejects an immediate bounty (`403 TRANSFER_GATE_LOCKED`), then submits a root prompt in `adaptive` mode using a utility sink (`Priority Tier 1`, `2.00 EMP`) while Account B is in `Answer` mode (`languages=['ja']`, `maxConcurrentPrompts=3`).
3. Account B receives the prompt in incoming queue, views it, and submits **2 consecutive responses** (`sequence_no = 1, 2`).
4. Account A sees both responses under the same ephemeral alias (`Human #XXXX`), rates response #1 with `5` stars, and verifies Account B's wallet increases by exact Controlled Mining amount (unlocking Account B's transfer gate).
5. Account A switches to `Answer` mode; Account B submits a prompt with a `5.00 EMP` bounty, Account A responds, and Account B releases the `5.00 EMP` bounty to Account A (verifying zero-sum `reserved -> available` ledger conservation).
6. Account A branches a follow-up prompt attaching prior response in the variable context window, then reloads the browser and confirms full conversation DAG persists locally in IndexedDB.
7. Account A blocks Account B's ephemeral alias, verifies `GET /api/blocks` returns only opaque `blockRef`, and confirms a subsequent prompt is **not** routed to Account B.
8. Account A submits a report and verifies `reports` + `audit_logs` entry without leaking non-participant data.
