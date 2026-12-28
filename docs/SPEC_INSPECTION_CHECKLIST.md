# NE3XS — Specification Inspection & Implementation Traceability Matrix

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

Use this checklist to **inspect and audit Dots's implementation** against the NE3XS specification safely and efficiently. Every requirement and hard invariant maps directly to its governing spec, database table(s), API endpoint(s), verification test ID, and ready-to-run read-only SQL audit query.

---

## 1. Automated Pre-Inspection Command

Run before any code review or milestone sign-off:
```bash
python3 scripts/verify_spec.py
```
Must exit `0` with zero schema, trigger, feature-flag, math-vector, token-vector, cross-reference, or secret-hygiene violations.

---

## 2. Hard Invariant Audit Matrix (`INV-01` – `INV-10`)

Any single `FAIL` below is an automatic release blocker.

| ID | Hard Invariant | DB / Code Enforcement | Verification Test | Status |
|---|---|---|---|---|
| `INV-01` | Zero negative EMP balances | `wallets` `CHECK (available_micro_emp >= 0)`, `CHECK (reserved_micro_emp >= 0)` + `FOR UPDATE` | `C-01`, SQL Audit #2 | `[ ]` |
| `INV-02` | Server-authoritative EMP (zero client mint) | All mutations server-side + `idempotency_keys` (`request_hash` + `in_progress` lock) | `C-01`, `C-02` | `[ ]` |
| `INV-03` | Immutable zero-sum double-entry ledger & tamper-evident audit | `trg_ledger_entries_immutable`, `trg_mining_awards_immutable`, `trg_audit_logs_no_update` | `C-01`, `C-04`, SQL Audit #1, #3, #5 | `[ ]` |
| `INV-04` | Single-mint per response (`<= 50 EMP`) | `mining_awards` `UNIQUE (response_id)` + `CHECK (awarded_micro_emp <= 50000000)` + `trg_responses_rating_immutable` + `409 ALREADY_RATED` | `U-01`, `C-02`, SQL Audit #4 | `[ ]` |
| `INV-05` | Zero fiat / crypto / ads / paid auto-scaling | No payment SDKs; dynamic queue + `rate_limit_buckets` + `429 QUEUE_SATURATED` | Code inspection + `docs/ROUTING_PROTOCOL.md` §5 | `[ ]` |
| `INV-06` | Only current encrypted, temporary image/audio storage allowed | Validate offline access for authorized peers, deny expired/revoked access, verify cleanup and retry. Keep report evidence isolated. | `tests/qa/offline-media.mjs`, `tests/qa/media-load.mjs`, AGENTS §3 | `[ ]` |
| `INV-07` | Zero AI surveillance / banned-word filters | Post-report only (`/api/reports`, `/api/mod/reports`); no LLM moderation calls | Code inspection + `docs/SECURITY.md` §3 | `[ ]` |
| `INV-08` | Per-prompt ephemeral anonymity | 4-hex HMAC alias `Human #XXXX`; zero peer `user_id` or `credential_id` in JSON | `U-03`, `S-02` | `[ ]` |
| `INV-09` | Strict participant & block isolation | Server verifies participant on prompt/signal; bidirectional `blocks` exclusion + `block_ref` | `S-01`, E2E #7 | `[ ]` |
| `INV-10` | Public repo secret hygiene & 18+ gate | `.gitignore`, `scripts/verify_spec.py`, server-bound `webauthn_challenges.age_confirmed` | `S-04`, `verify_spec.py` | `[ ]` |

---

## 3. Core Functional Requirement Traceability (`REQ-01` – `REQ-24`)

| Req ID | Decision Summary | Spec Reference | Primary Tables | Primary Endpoints | Test / Gate |
|---|---|---|---|---|---|
| `REQ-01` | Prompt-unit routing | `MASTER_SPEC` §2 #01 | `prompts`, `prompt_assignments` | `POST /api/prompts` | E2E #2–#3 |
| `REQ-02` | Variable context window (32 / 64) | `ARCHITECTURE` §2.2 | `prompts.context_snapshot` | `POST /api/prompts` | `U-05`, E2E #6 |
| `REQ-03` | Asynchronous response timing | `ROUTING_PROTOCOL` §6 | `prompt_assignments`, `responses` | `POST /api/prompts/:id/responses` | E2E #3 |
| `REQ-04` | One-to-Many + 10 burst cap + 4 modes | `ROUTING_PROTOCOL` §2, §5.2 | `responses` (`sequence_no 1..10`) | `POST /api/prompts/:id/responses` | E2E #3 |
| `REQ-05` | Controlled Mining + zero-sum ledger | `EMP_PROTOCOL` §1–§2 | `wallets`, `ledger_entries`, `mining_awards` | `POST /api/responses/:id/rate` | `U-01`, `C-02` |
| `REQ-06` | Asker high-rating trigger (`>= 4`) | `EMP_PROTOCOL` §2.1 | `responses`, `mining_awards` | `POST /api/responses/:id/rate` | `C-02`, E2E #4 |
| `REQ-07` | Mixed-lang token + hybrid formula + $D$ | `EMP_PROTOCOL` §2.2–§2.4 | `system_config`, `mining_awards` | `POST /api/responses/:id/rate` | `U-01`, `U-02` |
| `REQ-08` | EMP sinks, bounties, tips + Sybil gate | `EMP_PROTOCOL` §3–§5 | `bounty_escrows`, `rate_limit_buckets` | `/api/emp/bounties/:id/release`, `/api/emp/tips` | `C-03`, `C-04`, `S-07`, `S-08` |
| `REQ-09` | WebAuthn Passkeys + HttpOnly cookies | `SECURITY` §1 | `passkey_credentials`, `webauthn_challenges`, `sessions` | `/api/auth/passkey/*` | PoC #2, E2E #1 |
| `REQ-10` | Per-prompt ephemeral ID (`Human #XXXX`) | `SECURITY` §2 | `prompt_assignments.ephemeral_alias` | `GET /api/prompts/:id` | `U-03`, `S-02` |
| `REQ-11` | Local-first IndexedDB / OPFS + 24h sync | `ARCHITECTURE` §3, `DATABASE_SCHEMA` §3 | `user_events` + client IndexedDB/OPFS | `GET /api/sync/events` | `C-05`, E2E #6 |
| `REQ-12` | 24h TTL + EMP extension (up to 168h) | `MASTER_SPEC` §2 #12 | `prompts.expires_at` | `POST /api/prompts/:id/extend-ttl` | E2E / GC |
| `REQ-13` | Adaptive Parallel Router + Early-Stop | `ROUTING_PROTOCOL` §1–§2, §6 | `prompts.expansion_stopped` | `POST /api/prompts` | E2E #2–#3 |
| `REQ-14` | Concurrency cap + 45s presence + skip | `ROUTING_PROTOCOL` §3, §4 | `user_settings`, `users.last_seen_at` | `POST /api/assignments/:id/skip` | `U-07` |
| `REQ-15` | Human-MoE tags + Bayesian rep + explore | `ROUTING_PROTOCOL` §4 | `responder_tag_stats` | `PATCH /api/me/settings` | `U-04` |
| `REQ-16` | Multi-response sort + DAG branching | `MASTER_SPEC` §4.1 | `prompts.parent_prompt_id` | `GET /api/prompts/:id` | E2E #6 |
| `REQ-17` | Post-report moderation + RBAC audit | `SECURITY` §3–§4, `API_SPEC` §7 | `reports`, `report_evidence`, `audit_logs` | `/api/reports`, `/api/mod/reports/*` | E2E #8 |
| `REQ-18` | 18+ age gate + immediate suspension | `SECURITY` §1.1, §3 | `users.age_verified_18`, `terms_acceptances` | `/api/auth/passkey/register/*`, `/api/mod/reports/:id/resolve` | `S-04` |
| `REQ-19` | Offline delivery of images and audio | `API_SPEC` §5.1, `P2P_MEDIA_PROTOCOL` (historical WebRTC option) | `post_media` and encrypted R2 objects | `/api/upload`, `/api/files` | `INV-06`, `tests/qa/offline-media.mjs`. WebRTC checks remain open (PoC #5–#7, `U-06`, `S-05`). |
| `REQ-20` | Language routing (`ja`/`en` UI, Unicode) | `ROUTING_PROTOCOL` §3 | `user_settings.languages`, `prompts.target_language` | `PATCH /api/me/settings`, `POST /api/prompts` | E2E #2 |
| `REQ-21` | `NE3XS` + Phase 1–5 AI abstraction | `ARCHITECTURE` §4 | `prompts.inference_mode`, `responses.provider_type` | `POST /api/prompts` | `FF_AI_INFERENCE_PROVIDERS` |
| `REQ-22` | Autonomous ops + Single-Flight GC + Dots | `ARCHITECTURE` §6–§7, `DEPLOYMENT` §4 | `system_config.gc_lease`, `feature_flags` | `POST /api/internal/gc`, `PATCH /api/admin/flags/:key` | `C-06` |
| `REQ-23` | Free-tier 10GB cap + priority queue | `ARCHITECTURE` §6, `ROUTING_PROTOCOL` §5 | `rate_limit_buckets`, `system_config` | `GET /api/health` | SQL Audit #6 |
| `REQ-24` | Public launch on `ne3xs.com` + Legal gates | `DEPLOYMENT` §3, §5 | `WEBAUTHN_RP_ID=ne3xs.com` | `GET /api/health` | PoC #8 + Legal `UNCERTAIN` |

---

## 4. Ready-to-Run Read-Only SQL Audit Suite (Safe Live Inspection)

Execute these read-only queries against staging or production PostgreSQL during implementation inspection. Every violation query MUST return **0 rows** (and Query #5 MUST return **4 rows**):

```sql
-- Audit #1: Zero-sum double-entry conservation (MUST return 0 rows)
SELECT tx_id, SUM(delta_micro_emp) AS net_sum
FROM ledger_entries
GROUP BY tx_id
HAVING SUM(delta_micro_emp) <> 0;

-- Audit #2: Wallet-to-ledger reconciliation & non-negativity (MUST return 0 rows)
WITH ledger_totals AS (
  SELECT
    SUBSTRING(account_id FROM 6)::uuid AS user_id,
    COALESCE(SUM(delta_micro_emp) FILTER (WHERE bucket = 'available'), 0) AS ledger_avail,
    COALESCE(SUM(delta_micro_emp) FILTER (WHERE bucket = 'reserved'), 0) AS ledger_res
  FROM ledger_entries
  WHERE account_id LIKE 'user:%'
  GROUP BY 1
)
SELECT COALESCE(w.user_id, l.user_id) AS user_id,
       w.available_micro_emp, COALESCE(l.ledger_avail, 0) AS ledger_avail,
       w.reserved_micro_emp, COALESCE(l.ledger_res, 0) AS ledger_res
FROM wallets w
FULL OUTER JOIN ledger_totals l ON l.user_id = w.user_id
WHERE w.user_id IS NULL
   OR w.available_micro_emp < 0
   OR w.reserved_micro_emp < 0
   OR w.available_micro_emp <> COALESCE(l.ledger_avail, 0)
   OR w.reserved_micro_emp <> COALESCE(l.ledger_res, 0);

-- Audit #3: Escrow-to-reserved wallet reconciliation (MUST return 0 rows)
WITH escrow_totals AS (
  SELECT asker_id, SUM(total_micro_emp - released_micro_emp - refunded_micro_emp) AS open_escrow
  FROM bounty_escrows
  GROUP BY asker_id
)
SELECT COALESCE(w.user_id, e.asker_id) AS user_id,
       w.reserved_micro_emp, COALESCE(e.open_escrow, 0) AS open_escrow
FROM wallets w
FULL OUTER JOIN escrow_totals e ON e.asker_id = w.user_id
WHERE w.user_id IS NULL
   OR w.reserved_micro_emp <> COALESCE(e.open_escrow, 0);

-- Audit #4: Single-mint & hard-cap verification (MUST return 0 rows)
SELECT id, response_id, awarded_micro_emp
FROM mining_awards
WHERE awarded_micro_emp < 0 OR awarded_micro_emp > 50000000 OR asker_id = responder_id;

-- Audit #5: Immutability triggers installed & enabled (MUST return 4 rows)
SELECT tgname, tgenabled
FROM pg_trigger
WHERE tgname IN (
  'trg_ledger_entries_immutable',
  'trg_mining_awards_immutable',
  'trg_audit_logs_no_update',
  'trg_responses_rating_immutable'
)
  AND NOT tgisinternal;

-- Audit #6: ChatGPT Sites 10 GB storage watermark check (target < 70% = 7.0 GiB)
SELECT pg_database_size(current_database()) AS db_bytes,
       ROUND(pg_database_size(current_database()) / 1073741824.0, 3) AS db_gib;
```

---

## 5. Inspection Sign-Off Record (Copy into PR / Release Review)

| Field | Result |
|---|---|
| **Inspector / Reviewer** | `____________________` |
| **Target Commit SHA & Environment** | `____________________` (`local` / `preview` / `ne3xs.com`) |
| **`python3 scripts/verify_spec.py`** | `[ ] PASS (0 errors)` / `[ ] FAIL` |
| **8-Item ChatGPT Sites PoC Gate** | `[ ] 8/8 PASS` / `[ ] Partial (list fallbacks)` / `[ ] FAIL` |
| **Hard Invariants (`INV-01` – `INV-10`)** | `[ ] 10/10 PASS` / `[ ] FAIL` |
| **Read-Only SQL Audit Suite (#1 – #6)** | `[ ] 6/6 PASS` / `[ ] FAIL` |
| **2-User Live Passkey E2E (#1 – #8)** | `[ ] 8/8 PASS` / `[ ] FAIL` |
| **External Legal / Trademark Gates** | `[ ] Cleared` / `[ ] UNCERTAIN (blocks public GA)` |
| **Final Inspection Verdict** | `[ ] PASS` / `[ ] FAIL` / `[ ] UNCERTAIN` |
