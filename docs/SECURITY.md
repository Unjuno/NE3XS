# NE3XS — Security, Privacy & Moderation Architecture

**Governing Spec:** `docs/MASTER_SPEC.md` (Decisions #09, #10, #17, #18, #22)

---

## 1. Passwordless Passkey Authentication (WebAuthn / FIDO2)

NE3XS collects **zero passwords, zero email addresses, and zero legal names**.

### 1.1 Registration Flow (Server-Bound Age Gate)
1. User confirms **18+ age eligibility** and accepts current Terms of Service (`terms_version`).
2. Client calls `POST /api/auth/passkey/register/options` with `{ ageConfirmed: true, termsVersion }`.
3. Server validates `ageConfirmed === true` and `termsVersion === current_version`, generates a cryptographically random 32-byte challenge, stores it in `webauthn_challenges` with `age_confirmed = TRUE` and `terms_version` bound **server-side** (TTL `5 minutes`, single-use), and returns `PublicKeyCredentialCreationOptions` with `rp.id = WEBAUTHN_RP_ID`, `authenticatorSelection.residentKey = 'preferred'`, `userVerification = 'preferred'`.
4. Browser invokes `navigator.credentials.create(...)`.
5. Client posts attestation response to `POST /api/auth/passkey/register/verify`.
6. Server verifies origin (`WEBAUTHN_ORIGIN`), `rpId`, challenge match (consuming challenge atomically and verifying `challenge.age_confirmed = TRUE`), and attestation signature; creates `users` row, `passkey_credentials` row, `wallets` row (with starter grant subject to subnet Sybil cap), `terms_acceptances` row, and issues session cookie.

### 1.2 Login, Multi-Device Passkeys & Lockout Warning
- Login uses `POST /api/auth/passkey/login/options` → `navigator.credentials.get(...)` → `POST /api/auth/passkey/login/verify`.
- Server enforces `newSignCount > storedSignCount` (when authenticator supports non-zero counters) to detect cloned authenticators.
- Logged-in users can register additional Passkeys (e.g., phone + desktop) via `POST /api/auth/passkey/add/options` & `/verify`.
- **Mandatory Lockout Disclosure:** Because NE3XS stores no email or phone number, account recovery without a valid Passkey is impossible by design. Onboarding and Settings MUST clearly instruct users to enable synced platform Passkeys (iCloud Keychain / Google Password Manager) or register a second backup device Passkey.

### 1.3 Session & CSRF Hardening
- Sessions stored server-side in `sessions` table (hashed opaque 32-byte token using SHA-256; raw token only in cookie).
- Cookie attributes: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`.
- All state-changing endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) verify `Origin` / `Referer` header against `WEBAUTHN_ORIGIN` AND require a custom header `X-NE3XS-Client: 1` (blocks cross-site form CSRF).

---

## 2. Per-Prompt Ephemeral Anonymous IDs

To prevent cross-prompt tracking while maintaining internal reputation, blocks, and EMP accounting:

```text
raw_mac = HMAC-SHA256(key = ALIAS_HMAC_SECRET, msg = prompt_id + ":" + user_id)
hex_code = UPPER(HEX(raw_mac[0..1]))   // First 2 bytes = 4 uppercase hex chars -> e.g., "8F2A"
display_alias = "Human #" + hex_code
```

- **Determinism Within One Prompt:** If responder $U$ sends multiple consecutive responses to Prompt $P_1$, all display `Human #8F2A`, so the asker can follow their thread coherently.
- **Unlinkability Across Prompts:** On Prompt $P_2$, the same responder $U$ displays `Human #C91E`, mathematically unlinkable without `ALIAS_HMAC_SECRET`.
- **Collision Check:** On assignment, if two responders in the same prompt collide on the 4-hex prefix, append a deterministic disambiguator (`Human #8F2A-2`).
- **API Isolation Invariant:** Server serializers MUST NEVER include `responder_id` or `asker_id` UUIDs in peer-facing JSON payloads—only `display_alias` and `assignment_id` / `response_id`.

---

## 3. Post-Report Moderation (Zero AI Surveillance)

NE3XS explicitly rejects automated AI conversation monitoring, banned-word filters, and proactive admin reading of user chats:
1. **No Automated Content Censorship:** Prompt and response text are NOT sent to third-party moderation APIs or filtered by keyword blacklists.
2. **User-Initiated Reports (`POST /api/reports`):** Any participant may report a prompt, response, or P2P media session with a structured reason (`underage_user`, `illegal_content`, `harassment`, `spam_abuse`, `emp_farming`, `other`) and optional notes.
3. **Instant Bidirectional Blocking (`POST /api/blocks`):** Any user can block the ephemeral author of a prompt or response (resolved server-side via `prompt_id` / `response_id` without ever revealing the target's persistent `user_id`; listed via opaque `block_ref`). Blocked pairs are immediately excluded from all future routing and signaling.
4. **Underage (18+) Enforcement:** If a user is reported and verified to be under 18, their account `status` is immediately set to `suspended`, active sessions are revoked, and pending routing assignments are terminated.
5. **Non-Content Structural Protections (Always Active):**
   - PostgreSQL-native per-IP/subnet (hashed with `SUBNET_HASH_SALT`) and per-account rate limiting (`rate_limit_buckets`) on signup, prompt creation, response submission, signaling, and reporting.
   - EMP anti-Sybil & anti-collusion caps (`docs/EMP_PROTOCOL.md` §5).
   - Strict payload byte limits (`16 KiB` text/signaling, `2 MiB` report evidence) and strict XSS/HTML escaping (Markdown rendered safely without raw HTML execution).

---

## 4. Role-Based Access Control (RBAC) & Autonomous Ops Boundaries

| Role | Capabilities | Prohibited Actions |
|---|---|---|
| `user` | Ask, Answer, Idle, manage own Passkeys/settings/blocks, spend own EMP, submit reports | Read non-participant prompts, mutate EMP directly, view other users' `user_id` |
| `moderator` | View **only explicitly reported** prompts/responses/evidence, suspend/unsuspend abusive accounts | Browse unreported chats, mutate EMP wallets/ledger, alter system config |
| `auditor` | Read-only access to `audit_logs`, aggregate metrics, ledger invariant checks | Read user chat content, mutate any data |
| `admin` / `owner` | Manage `feature_flags`, `system_config`, emergency kill switches, role assignments | Direct manual `UPDATE`/`DELETE` on `ledger_entries` or `wallets` (strictly forbidden by invariant) |

Every privileged action (`moderator`, `admin`, `owner`) MUST write a tamper-evident record to `audit_logs` (`UPDATE` physically forbidden by `trg_audit_logs_no_update`; `DELETE` permitted only for rows `> 30 days` old during `>= 80%` storage-watermark GC) containing `actor_user_id`, `action`, `target_type`, `target_id`, `reason`, and `created_at`.

---

## 5. HTTP Security Headers & Input Validation

All responses MUST include:
- `Content-Security-Policy`: `default-src 'self'; script-src 'self' 'nonce-<per-request-nonce>'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; connect-src 'self' wss://<WEBAUTHN_RP_ID>` *(Next.js App Router middleware injects a per-request CSP nonce for hydration scripts; `blob:` is allowed strictly for verified local/P2P media rendering; `wss://` matches configured `WEBAUTHN_RP_ID` across preview and production)*.
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`
- All request bodies validated with strict schema validation (e.g., `zod`) rejecting unknown fields, oversized strings, and invalid UUIDs with `400 VALIDATION_ERROR`.
