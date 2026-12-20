# NE3XS · Sites runtime decision and inspection

2026-12-20. This addendum governs the Sites build only. The owner authorized architecture and specification changes to retain the product concept. Preserve the PostgreSQL design as a reference. Implementation and local testing may proceed privately while live gates remain open. No public launch is authorized by this addendum.

## Architecture and scope

- The Cloudflare Worker serves nonce-protected HTML, JS, CSS and JSON. The private deployment uses Sites' Vinext packaging with a custom Worker entry. The portable repository build uses esbuild for the same entry point. No paid services, AI providers, content classifiers or automatic public access.
- D1 serializes writes. Use a single DB.batch per mutation including the unique idempotency receipt, conditional writes, and guards. A failed statement must roll back the whole batch. No application-side balance update. The movements record represents one positive integer amount between two different accounts. ledger_entries projects both signs, wallets projects their sums. Trigger balance rejects overdrafts. Escrow uses a dedicated account for each prompt. This replaces PostgreSQL row locks. Do not assume parity before deployed races and audits.
- The Worker API uses /api/options and /api/finish for passkeys, /api/mode, /api/sync/events for short polling, /api/prompt, /api/reply, /api/skip, /api/close, /api/rate, /api/tip, /api/release, /api/report, /api/block, /api/blocks, /api/admin, /api/moderate and /api/bootstrap. Mutation bodies are defined in sites/nexus/api.mjs. GET sync includes recent snapshots and an event cursor. Local archive stores up to 150 owned questions. Parent pointers are visible only to their owner. Only the selected text is routed. Media is disabled. RTC requests return 403. Never send files to D1.
- Polling is opportunistic. Foreground requests advance dispatch and periodic cleanup. A dormant service has no hard deletion deadline without a scheduler. Raw text is cleared after expiry plus 24 hours on the next cleanup. Report snapshots have a 30-day cleanup threshold. No off-site alerts or background agent has been activated.
- The IP bucket trusts the hosting edge's CF-Connecting-IP only. Verify the edge overwrites inbound values. A missing header shares a conservative bucket. Verify that passkey origins, reserved cookie names, D1 view and trigger behavior, storage limits, and rate limits work on the target before general availability.

## Inspection Sign-Off Record

| Field | Evidence |
| --- | --- |
| Inspector / reviewer | Codex, automated checks only |
| Target commit and environment | Unjuno/NE3XS main e8e656537ead68bf53d445f029416fa971df4d7a as baseline. Private Sites f93f4dd3ecb0660bfbef91c77d54bc02974a845e |
| Specification verifier | Run python3 scripts/verify_spec.py from root. Counts the original PostgreSQL reference schema. Excludes only generated sites dependencies and build output from the added path filter. |
| ChatGPT Sites PoC | Partial. D1 binding and app tables confirmed after deployment. No live restart read across accounts, passkey login, 20-way spend or SSE certification. Polling selected. SDP/ICE and host-to-host 1 MiB SHA transfer not certified. Local RTC ICE gathering timed out. No cross-network STUN or TURN result. Domain health originally returned HTTP 302. |
| INV-01 to INV-10 | UNCERTAIN on deployed environment. No production users or payments. Synthetic data only in local tests. |
| SQL audits 1 to 6 | PostgreSQL 17 isolated schema smoke test: 0/0/0/0 violations, 4 enabled triggers, about 0.01 GiB. SQLite revised tests/audit.sql: 0/0/0/0, six triggers, under 7 GiB. D1 release snapshot #1–4 zero violations on an empty DB, #5 six triggers, #6 size pending. |
| Two-user live Passkey 1 to 8 | UNCERTAIN. Local browser runs use virtual authenticators. They are not hosted E2E. |
| External legal / trademark | Telecommunications Business Act, Payment Services Act, APPI and NE3XS trademark each UNCERTAIN. |
| Final verdict | FAIL for public launch. Owner-only test deployment. |

## Test coverage and release gates

Use sites/README.md commands. Token vectors 3 and award vectors 5 exact. U01–U07 covered to varying degrees by local assertions including 64 frames with corruption rejection and exclusion at 46 seconds. C01–C04 local promises exercise 20 spends, 10 ratings, opposite tips and close versus release, using synchronous SQLite transactions. C05–C06 checked locally for ordered event replay and one GC winner out of ten contenders. S01–S08 have partial local evidence, including reciprocal award suppression and three registrations sharing one IP bucket. Live concurrency and security remain unverified. Security headers are set at Worker level. No independent penetration test.

Production cutover remains pending. Confirm legal gates, deployed security and resource tests, custom domain TLS, the DNS owner and operational responder. Use an isolated clean production database, no preview accounts. Derive RP ID from the final HTTPS hostname ne3xs.com. Complete the one-time owner bootstrap and remove the secret. Recheck health, access isolation, backups, retention and rollback before opening registration.

## Execution notes, December 20, 2026

- Sites release appgdep_6b276421e82c819191e58ffb433b2f3c succeeded. Site database overview listed 18 tables including the original probe table. No public access was enabled. An unauthenticated API call was gated with 401. No authentication bypass token was generated.
- node tests/check.mjs ran against a temporary SQLite DB. Source and local bundle tested separately. npm run build produced dist/worker.mjs. python3 tests/browser.py served this bundle via a local test transport for three independent Chromium 158.0.8127.0 virtual CTAP2 accounts. The first two received 20 EMP, the third zero. Covered login after logout, new-account bounty refusal, priority debit, adaptive matching, sequential replies under one alias, high rating, reversal of roles, five EMP release, parent link after IndexedDB reload, block and report. This test mixes UI actions and same-origin API actions and does not include live D1.
- python3 tests/rtc.py timed out waiting six seconds for ICE gathering. No peer transfer has been certified. All seven flags remain off. Local framing and SHA-256 verification are separate tests.
- Wrangler local D1 accepted migrations 0000–0002. Running the first five statements of tests/audit.sql via wrangler d1 execute DB --local produced no violations and the expected six trigger names. The last query using page_count and page_size returned SQLITE_AUTH on D1. Use runtime D1 metadata for usage and verify the actual provider budget before enabling public writes. Do not count that audit as passed.
- Remaining: unverified Sites authenticated flow, external checks, actual P2P activation and relay, scheduled cleanup and notifications, production moderation staffing, independent release review, hosted performance and complete live acceptance. No API bridge, Postgres credentials or external services were provisioned.

## Asker picture release, 2026-12-20

Private Sites deployment appgdep_6b2766fb1e3481919350737515c0b491 succeeded with source d55c7a6de8c4b2750442f812df1d7e69e8a83691. The hosted DB overview includes asker_icons. Domain validation and TLS remain pending. The public launch verdict above is unchanged.

POST /api/avatar accepts a single icon number, 1 through 8, or 0 for removal. Ask mode is enforced in both the handler and the atomic batch. Prompt participants see the current icon even for older prompts. Reusing it could link prompts. Replies do not include a portrait. A personal JPEG, PNG or WebP up to 5 MB is cropped into a 128 px JPEG in account-scoped localStorage. It stays in that browser until erased or site data is cleared. This preference is outside the encrypted conversation backup. On a shared device remove the photo before leaving.

Ran python3 scripts/verify_spec.py (0 errors), npm test, npm run build, python3 tests/browser.py, Sites build-site.mjs and Wrangler local migration 0003. Local browser checks passed for photo persistence, absence of image data URLs in API requests, icon display on the recipient, 403 when editing as a respondent and clearing both settings. Local tests used 1360 and 390 CSS pixel widths and virtual passkeys. No hosted multi-user test is claimed.

## Live aggregate checks and browser storage

Sites deployment appgdep_6b2767a1c020819183891ec1249a7f95 succeeded. Migration 0004 materialized a single aggregate snapshot of the first five read-only checks. Sites read_database_table_rows on release_checks returned checked_at 1797744552, violations 0/0/0/0, triggers balance, immutable_audit, immutable_d, immutable_rating, immutable_u and no_delete_audit. Both account_count and movement_count were zero. This establishes schema presence only. Repeat the audit after realistic transactions. This table does not refresh automatically.

python3 tests/opfs.py passed in Chromium for 1 MiB split into 64 frames, a SHA-256 comparison after reload, rejection of a damaged frame without writing an extra file and removal of the test file. Retrying local RTC with a longer ICE window still failed to open a channel. Diagnostic run found no local candidates. No network transfer pass is claimed.
