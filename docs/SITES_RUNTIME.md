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
| Target commit and environment | Unjuno/NE3XS main e8e656537ead68bf53d445f029416fa971df4d7a as baseline. Sites v7 fba54630a4c6446b0891361b0972ef511e96d895 |
| Specification verifier | Run python3 scripts/verify_spec.py from root. Counts the original PostgreSQL reference schema. Excludes generated sites dependencies, Python bytecode cache and build output from the added path filter. |
| ChatGPT Sites PoC | Partial. D1 binding and app tables confirmed after deployment. No live restart read across accounts, passkey login, 20-way spend or SSE certification. Polling selected. SDP/ICE and host-to-host 1 MiB SHA transfer not certified. Local RTC ICE gathering timed out. No cross-network STUN or TURN result. Domain health originally returned HTTP 302. |
| INV-01 to INV-10 | UNCERTAIN on deployed environment. No payments. Synthetic test data has also been written to the beta DB. |
| SQL audits 1 to 6 | PostgreSQL 17 isolated schema smoke test: 0/0/0/0 violations, 4 enabled triggers, about 0.01 GiB. SQLite revised tests/audit.sql: 0/0/0/0, six triggers, under 7 GiB. D1 activity snapshot #1–4 zero violations across eight movements, #5 six triggers, #6 size pending. |
| Two-user live Passkey 1 to 8 | Partial hosted runs with virtual passkeys, see below. No physical-device pass. |
| External legal / trademark | Telecommunications Business Act, Payment Services Act, APPI and NE3XS trademark each UNCERTAIN. |
| Final verdict | FAIL for GA. Link-accessible beta approved separately by the owner. |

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

## Link-accessible test release

On December 20, 2026, the owner authorized link access for testing at https://ne3xs-poc.unjuno.chatgpt.site/. Sites reports public and active. Deployment appgdep_6b2768e07a188191a23f0c1d2d312ded keeps that audience. No sign-in bypass was issued. This is a public URL. Do not submit sensitive information. Passkeys are bound to this host. The custom domain requires fresh enrollment. The earlier owner-only records above refer to previous deployments.

The first HTTP forwarding harness failed to establish a usable session. Testing via Chromium directly through the executor HTTPS proxy retained the session cookie. The executor proxy CA was untrusted by this Chromium, so this run ignored browser certificate errors. A separate curl request with normal TLS verification returned HTTP 200 and /api/health returned ok true with media false. No independent device or custom-domain TLS certification. Stale polls after sign-out were observed on the previous build. This deployment invalidates preceding sync requests and isolates asynchronous history writes by account.

### Public origin checks

The deployed version 6 source commit was verified against the Sites checkout using get_site_version and git rev-parse HEAD. The GitHub sites/ directory holds the portable application, not a copy of the full provider project.

Chromium 1360 and 390 CSS pixel windows ran in separate browser processes using virtual CTAP2 passkeys at the public Sites origin. Both registered, signed out and signed back in, with successful cookie-authenticated sync. Two accounts received no starter balance following repeated registration attempts. A bounty was denied with HTTP 403. A free adaptive prompt delivered, the recipient saw the icon, had no local photograph and could not edit the icon (403). Two replies shared one alias. The first five-star rating earned 2,850,822 micro-EMP. Removing the icon and local photo propagated correctly. A premature check for a new assignment directly after reversing roles failed. Dispatch is poll-driven with a 15 second presence update. Repeat checks must allow for dispatch before testing receipt. The separate local browser regression now also holds a successful sync across logout and verifies that the user stays signed out.

Account registration, test messages and ledger entries persist in the hosted DB under the normal retention rules. Never copy preview accounts or secrets to the new RP host.

### Follow-up and sign-off evidence

The follow-up used Chromium against the public origin, with real D1 requests and virtual passkeys. It polled up to 12 times at 3.5 second intervals for assignment. Both test sessions returned to idle and signed out. The four prompts of this follow-up were closed. Earlier interrupted attempts remain subject to retention. Tests/hosted.py (lowercase tests directory) contains the portable variant with an explicit test-host guard and normal certificate validation.

| Live case | Result |
| --- | --- |
| 1 | Partial. Initial balances were 20 and 0 EMP in the follow-up. Starter grant limit applied on repeated signups. |
| 2 | Partial. Locked bounty denied 403, adaptive free prompt delivered. Priority spend tested locally only. |
| 3 | Two sequential replies accepted, same alias. |
| 4 | Five-star rating credited 5,338,705 micro-EMP. Independent live recalculation of the demand factor pending. |
| 5 | Roles reversed. 5 EMP reserved and released, receiver gained 5 EMP and escrow emptied. |
| 6 | Branch parent survived IndexedDB reload. |
| 7 | Block response contained only blockRef. No delivery of subsequent prompt in three checks eight seconds apart. |
| 8 | Report accepted, aggregate audit confirmed one report linked to its matching audit action. No live third-party isolation certification. |

Version 7 deployment appgdep_6b276a038ccc8191b17b8e91df8dd5b1 succeeded. Source hash confirmed by get_site_version. Sites DB read of activity_checks at 1797745162 found 7 accounts, 8 movements, 3 starter grants, 2 mining awards, 1 release of 5 EMP and 1 report with 1 matching audit log. The four violation counts were all zero. Trigger names matched the six from the first snapshot. D1 size remains unverified. No content or identifiers were collected by these aggregate snapshots. The audit snapshot has no automatic refresh. The link remains public by express owner request. External gates remain UNCERTAIN.

## Conversation interface and recipient-limited follow-ups

Sites source 3be33f2f7abf985a876c09c3097ff923db8121e2, deployment appgdep_6b2774c22588819182096ad0f12e9cc4. The action row prioritizes asking a follow-up. Star selection is optional and opened on demand. Sorting is available when there are multiple replies. The overflow menu groups quoting, blocking and reporting. Removing zero-value labels does not change prices. Delivery status reflects an active assignment, not a read receipt.

A prompt with follow and parent references must be a free single-recipient request. The server checks that the author owns the active parent, reconstructs context from the question and selected reply, and assigns a new prompt-scoped alias. It rechecks availability, blocks, skip and remaining slots inside the batch. A failed guard rolls back the request. The general router explicitly excludes follow prompts. No automatic reassignment occurs. No persistent recipient ID is exposed. A participant can infer continuity by design. The UI distinguishes quoting into a new general prompt from sending a direct follow-up.

Verification commands from sites include npm run build, npm test and python3 tests/browser.py. Tests cover authorization, unavailable recipients, double requests, receipt replay, rollback, participant isolation, the mobile follow-up notification and return reply, optional rating, report and block controls, and the existing EMP regression suite. The hosted site uses the same application code within Sites packaging.
