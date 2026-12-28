# NE3XS — HTTP, Realtime & WebRTC Signaling API Specification

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Governing Spec:** `docs/MASTER_SPEC.md`, `docs/EMP_PROTOCOL.md`, `docs/ROUTING_PROTOCOL.md`, `docs/P2P_MEDIA_PROTOCOL.md`, `docs/SECURITY.md`  
**Base URL:** `https://ne3xs.com/api`  
**Content-Type:** `application/json; charset=utf-8`

---

## 1. Global Conventions

### 1.1 Required Headers
- **Authenticated Routes:** Valid `ne3xs_session` cookie (`HttpOnly; Secure; SameSite=Lax`).
- **All State-Changing Routes (`POST`, `PATCH`, `PUT`, `DELETE`):**
  - `X-NE3XS-Client: 1` (CSRF mitigation)
  - Matching `Origin` header (`WEBAUTHN_ORIGIN`)
- **All EMP-Mutating Routes (Prompt with EMP spend, Rating/Mining, Bounty Release, Tip, TTL Extension):**
  - `Idempotency-Key: <UUIDv4>` (required).
  - **Crash-Safe Single-Transaction Protocol:** Execute the `idempotency_keys` insert (`status='in_progress'`), EMP mutation, and final update (`status='completed'`) inside the **same PostgreSQL ACID transaction** (so a mid-request serverless crash rolls back cleanly instead of leaving a stuck `in_progress` key). On PK conflict:
    - If `status = 'in_progress'` → return `409 IDEMPOTENCY_IN_PROGRESS` (`Retry-After: 1`).
    - If `status = 'completed'` and `request_hash` differs → return `409 IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`.
    - If `status = 'completed'` and `request_hash` matches → replay cached `response_status` and `response_body`.
- **Internal GC Route:**
  - `X-Internal-GC-Secret: <INTERNAL_GC_SECRET>` (constant-time comparison)

### 1.2 Standard Error Envelope
```json
{
  "error": {
    "code": "INSUFFICIENT_EMP",
    "message": "Available EMP balance is lower than required cost.",
    "details": { "requiredMicroEmp": 5000000, "availableMicroEmp": 2000000 }
  }
}
```
Common error codes: `UNAUTHORIZED (401)`, `FORBIDDEN (403)`, `AGE_GATE_REQUIRED (403)`, `FEATURE_DISABLED (403)`, `TRANSFER_GATE_LOCKED (403)`, `NOT_FOUND (404)`, `GONE (410)`, `VALIDATION_ERROR (400)`, `NON_HUMAN_PROVIDER (400)`, `INSUFFICIENT_EMP (409)`, `ALREADY_RATED (409)`, `IDEMPOTENCY_IN_PROGRESS (409)`, `IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD (409)`, `CONFLICT (409)`, `QUEUE_SATURATED (429)`, `RATE_LIMITED (429)`, `EMP_MUTATIONS_PAUSED (503)`, `MAINTENANCE_READONLY (503)`.

---

## 2. Authentication & Profile Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/passkey/register/options` | Public | Begin Passkey signup. Body: `{ "ageConfirmed": true, "termsVersion": "2026-12-v1" }`. Binds `age_confirmed` & `terms_version` server-side to challenge row. |
| `POST` | `/api/auth/passkey/register/verify` | Public | Verify attestation, create user + wallet (+ starter grant subject to subnet Sybil cap), set session cookie. |
| `POST` | `/api/auth/passkey/login/options` | Public | Begin Passkey login. Returns WebAuthn request options. |
| `POST` | `/api/auth/passkey/login/verify` | Public | Verify assertion, check `sign_count`, set session cookie. |
| `GET` | `/api/auth/passkey/credentials` | Auth | List user's registered Passkeys (`id`, `deviceLabel`, `createdAt`, `lastUsedAt`). |
| `POST` | `/api/auth/passkey/add/options` | Auth | Begin adding a secondary device Passkey. |
| `POST` | `/api/auth/passkey/add/verify` | Auth | Verify and attach secondary Passkey. |
| `DELETE` | `/api/auth/passkey/credentials/:id` | Auth | Remove a lost Passkey (rejected with `409 CONFLICT` if it is the user's only Passkey). |
| `POST` | `/api/auth/logout` | Auth | Revoke current session and clear cookie. |
| `GET` | `/api/me` | Auth | Return current user role, mode, settings, wallet summary (`availableMicroEmp`, `reservedMicroEmp`), and registered Passkey count. |
| `PATCH` | `/api/me/settings` | Auth | Update `uiLocale`, `theme`, `languages[]`, `expertiseTags[]`, `maxConcurrentPrompts (1-10)`, `webrtcRelayOnly`. |
| `POST` | `/api/me/mode` | Auth | Switch active mode: `{ "mode": "ask" | "answer" | "idle" }`. Switching to `idle` stops new dispatches immediately. |
| `POST` | `/api/me/delete` | Auth | Soft-delete account (`status = 'deleted'`), close open prompts, refund unreleased escrows, revoke all sessions/Passkeys, preserve immutable ledger. |
| `GET` | `/api/config/flags` | Public | Return active public `feature_flags` and runtime limits (`transportMode`, `defaultTtlHours`, `maxContextMessages`). |

---

## 3. Prompt DAG, Routing & Response Endpoints

### 3.1 Ask Mode
- **`GET /api/prompts?status=active&limit=50`** *(Auth)*
  - Returns the asker's currently non-purged server prompts (used to hydrate IndexedDB when signing into a second device).

- **`POST /api/prompts`** *(Auth + `Idempotency-Key` if EMP spend > 0)*
  - **Limits:** `bodyText` `1..16,384` UTF-8 bytes; `contextSnapshot` `<= 32` msgs / `32,768` bytes (`64` / `65,536` with EMP expansion).
  - **Request Body:**
    ```json
    {
      "conversationId": "uuid-optional-for-root",
      "parentPromptId": "uuid-or-null",
      "inferenceMode": "human",
      "routingMode": "adaptive",
      "targetResponderCount": 3,
      "targetLanguage": "ja",
      "expertiseTags": ["programming", "architecture"],
      "bodyText": "How would you design a local-first DAG chat?",
      "contextSnapshot": [
        { "role": "asker", "alias": "You", "text": "Previous question..." },
        { "role": "responder", "alias": "Human #8F2A", "text": "Previous answer..." }
      ],
      "expandContextCap": false,
      "priorityTier": 0,
      "bountyMicroEmp": 0
    }
    ```
  - **Behavior:** Validates payload sizes, Anti-Sybil transfer gate (if `bountyMicroEmp > 0`), and EMP costs atomically; reserves bounty (`available -> reserved`); burns utility sinks (`available -> system:sink_burn`); inserts prompt; dispatches Wave 0 via `AdaptiveParallelRouter`.
  - **Response (`201`):** `{ "prompt": { ... }, "dispatchedCount": 3, "wallet": { ... } }`.

- **`GET /api/prompts/:promptId`** *(Auth; participant-only)*
  - Returns prompt details, current routing wave status, remaining TTL, and all responses (with `ephemeralAlias` only—never `responder_id`).

- **`POST /api/prompts/:promptId/extend-ttl`** *(Auth + `Idempotency-Key`)*
  - Body: `{ "addHours": 24 }` (multiples of 24, max total `168h`). Burns `2 EMP` per 24h atomically.

- **`POST /api/prompts/:promptId/close`** *(Auth; asker-only)*
  - Closes prompt to new responses and refunds any unreleased `bounty_escrows` atomically.

### 3.2 Answer Mode
- **`GET /api/queue/incoming`** *(Auth; `mode = 'answer'`)*
  - Refreshes responder's `last_seen_at` presence heartbeat (throttled 15s) and returns prompts currently assigned (`status IN ('dispatched', 'viewed')`), including `assignmentId`, `promptId`, `bodyText`, `contextSnapshot`, `targetLanguage`, `expertiseTags`, `bountyMicroEmp`, `expiresAt`, and estimated EMP reward range.
- **`POST /api/assignments/:assignmentId/view`** *(Auth; assigned responder)*
  - Marks assignment as `viewed`.
- **`POST /api/assignments/:assignmentId/skip`** *(Auth; assigned responder)*
  - Marks assignment as `skipped`, frees concurrency slot immediately, and triggers replacement wave if prompt is still open.
- **`POST /api/prompts/:promptId/responses`** *(Auth; assigned responder)*
  - Body: `{ "bodyText": "..." }` (`1..16,384` UTF-8 bytes).
  - Supports **One-to-Many consecutive replies** up to `sequence_no = 10` per responder per prompt (`5s` minimum cooldown). Sets `prompts.expansion_stopped = true` on first response in `adaptive` mode.

### 3.3 Ratings & Controlled Mining
- **`POST /api/responses/:responseId/rate`** *(Auth; asker-only + `Idempotency-Key`)*
  - Body: `{ "rating": 5 }` (`1–5` integer). **Immutable once rated** (re-rating returns `409 ALREADY_RATED`).
  - If `rating >= 4`, executes Controlled Mining formula (`docs/EMP_PROTOCOL.md` §2) inside the same ACID transaction (returning `awardedMicroEmp: 0` with `capReason: "RESPONDER_INACTIVE"` if human responder is inactive, or `"NON_HUMAN_PROVIDER"` without inserting into `mining_awards` if `provider_type = 'ai'`).
  - **Response (`200`):** `{ "responseId": "...", "rating": 5, "miningAward": { "awardedMicroEmp": 13788898, "capReason": null } }`.

---

## 4. EMP Wallet, Bounties & Tips Endpoints

- **`GET /api/wallet`** *(Auth)*: Returns `{ "availableMicroEmp", "reservedMicroEmp", "dailyMinedMicroEmp", "dailyMintCapMicroEmp", "supplyDemandFactorD", "transferGateUnlocked" }`.
- **`GET /api/wallet/history?cursor=<id>&limit=50`** *(Auth)*: Paginated read-only list of the user's `ledger_entries`.
- **`POST /api/emp/bounties/:promptId/release`** *(Auth; asker-only + `Idempotency-Key`)*
  - Body: `{ "responseId": "uuid", "amountMicroEmp": 5000000 }`. Rejects AI responses with `400 NON_HUMAN_PROVIDER`.
  - Releases specified micro-EMP from asker's `reserved` bucket to the responder's `available` bucket (never requiring the client to know `responder_id`).
- **`POST /api/emp/tips`** *(Auth; asker-only + `Idempotency-Key`)*
  - Body: `{ "responseId": "uuid", "amountMicroEmp": 2000000 }`. Rejects AI responses with `400 NON_HUMAN_PROVIDER`.
  - Enforces Anti-Sybil Transfer Gate (`403 TRANSFER_GATE_LOCKED` if unmet) and transfers atomically (`1–200 EMP`) with ascending `user_id` lock ordering.

---

## 5. Attachments, realtime sync and legacy signaling

### 5.1 Current attachment delivery

These Worker routes require an authenticated `__Host-ne3xs` session and `X-NE3XS-Client: 1`. POST requests also require a matching Origin.

- `POST /api/upload` accepts concatenated JPEG or PCM WAV parts as `application/octet-stream`. Set `X-NE3XS-Parts` to comma-separated byte lengths, one per part. Each of the 1–5 parts is limited to 2 MiB. The response contains `token` and `kinds` (`i` for image, `a` for audio). Staging expires after 900 seconds.
- The uploader includes the token as `bundle` in an authenticated, idempotent `POST /api/prompt` or `POST /api/reply`. The attachment becomes readable on commit. Sync includes a `media` string of slot kinds on the associated post.
- `GET /api/files?post=<prompt-or-reply-id>&slot=<0-4>` returns the authorized slot as `image/jpeg` or `audio/wav` with `Cache-Control: no-store`. A prompt assignment alone grants no access to another responder's reply. Sender presence is unnecessary. Expiry, blocks and revocation still apply under the [current limits](PRODUCT_BASELINE-2026-12-27.md).

### 5.2 Historical realtime and WebRTC contracts

The current Worker keeps the RTC routes disabled. WebRTC PoC items remain unverified.

- **`GET /api/realtime/ws`** or **`GET /api/realtime/sse`** *(Auth; optional based on PoC #4)*: Pushes `user_events` in real time.
- **`GET /api/sync/events?cursor=<last_event_id>`** *(Auth; guaranteed baseline)*: Refreshes `last_seen_at` (throttled 15s), returns monotonic `user_events` with `id > cursor` (limit 100) plus `nextCursor` and `X-Poll-Interval-Ms` header.
- **`GET /api/rtc/ice-servers`** *(Auth)*: Returns STUN URLs and time-limited ephemeral TURN credentials (when configured).
- **`POST /api/rtc/signal`** *(Auth; participant-only; max `16 KiB` payload; `30/min` rate limit)*
  - Body: `{ "promptId": "uuid", "targetAlias": "Human #8F2A", "peerSessionId": "uuid", "signalType": "offer|answer|ice_candidate|hangup", "mediaCapability": "image_p2p", "payload": { ... } }`.
  - Verifies corresponding `FF_MEDIA_*` flag is `true` and both users are active non-blocked participants on `promptId`.

---

## 6. Safety, Blocking, Reporting & Health Endpoints

- **`GET /api/blocks`** *(Auth)*: Lists user's active blocks as opaque tokens `{ "blockRef", "createdAt" }` (backed by `blocks.block_ref`, never exposing `blocked_id`).
- **`POST /api/blocks`** *(Auth)*: Body: `{ "promptId": "uuid", "targetAlias": "Human #8F2A" }` (server resolves `target_user_id` privately without leaking it).
- **`DELETE /api/blocks/:blockRef`** *(Auth)*: Unblock by opaque `block_ref`.
- **`POST /api/reports`** *(Auth)*: Body: `{ "promptId": "uuid", "responseId": "uuid-optional", "targetAlias": "Human #8F2A", "reason": "underage_user|illegal_content|harassment|spam_abuse|emp_farming|other", "details": "...", "evidence": { "mimeType": "image/webp", "base64": "...", "sha256Hex": "..." } }`.
- **`GET /api/health`** *(Public)*: Lightweight health probe returning `{ "status": "ok", "storageLevel": "normal", "transport": "polling|ws|sse" }` (zero secrets or internal counts exposed).
- **`POST /api/internal/gc`** *(Header `X-Internal-GC-Secret`)*: Acquires `gc_lease` and idempotently executes TTL expiry, escrow refunds, signaling/event/rate-limit cleanup, and supply-demand factor $D$ recalculation.

---

## 7. Moderation, Audit & Admin Endpoints (Strict RBAC + Mandatory `audit_logs`)

*Invariant:* There are **NO** admin endpoints to browse unreported chats or directly mutate `wallets` / `ledger_entries`.

| Method | Path | Allowed Roles | Purpose |
|---|---|---|---|
| `GET` | `/api/mod/reports?status=open&limit=50` | `moderator`, `admin`, `owner` | View **only** explicitly reported items, `content_snapshot`, and attached `report_evidence` metadata. |
| `POST` | `/api/mod/reports/:reportId/resolve` | `moderator`, `admin`, `owner` | Body: `{ "status": "resolved_action_taken|resolved_dismissed", "suspendTarget": true|false, "reason": "..." }`. If `suspendTarget=true`, immediately sets target `status='suspended'`, revokes sessions & active responder assignments, closes all of the target's `queued`/`open` prompts (expiring their dispatches so no other user receives them), and refunds any unreleased `bounty_escrows` atomically. Always writes `audit_logs`. |
| `GET` | `/api/audit/logs?cursor=<id>&limit=50` | `auditor`, `admin`, `owner` | Read-only paginated view of `audit_logs`. |
| `GET` | `/api/audit/ledger-invariants` | `auditor`, `admin`, `owner` | Read-only SQL verification returning `{ "zeroSumViolations": 0, "negativeWallets": 0, "escrowDrift": 0, "status": "ok|violation" }`. |
| `PATCH` | `/api/admin/flags/:key` | `admin`, `owner` | Body: `{ "enabled": true|false, "reason": "..." }`. Toggles a `feature_flags` circuit breaker and writes `audit_logs`. |
| `POST` | `/api/admin/bootstrap` | Auth + `ADMIN_BOOTSTRAP_RECOVERY_TOKEN` | One-time promotion of the initial `owner` account; permanently returns `410 GONE` once any `owner` exists in `users`. |
