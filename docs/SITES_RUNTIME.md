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
| Target commit and environment | Unjuno/NE3XS main e8e656537ead68bf53d445f029416fa971df4d7a as baseline. Private Sites cff99592199d3f072feebdf43e3eb5a6c5e3b545 |
| Specification verifier | Run python3 scripts/verify_spec.py from root. Counts the original PostgreSQL reference schema. Excludes only generated sites dependencies and build output from the added path filter. |
| ChatGPT Sites PoC | Partial. D1 binding and app tables confirmed after deployment. No live restart read across accounts, passkey login, 20-way spend or SSE certification. Polling selected. SDP/ICE and host-to-host 1 MiB SHA transfer not certified. Local RTC ICE gathering timed out. No cross-network STUN or TURN result. Domain health originally returned HTTP 302. |
| INV-01 to INV-10 | UNCERTAIN on deployed environment. No production users or payments. Synthetic data only in local tests. |
| SQL audits 1 to 6 | PostgreSQL 17 isolated schema smoke test: 0/0/0/0 violations, 4 enabled triggers, about 0.01 GiB. SQLite revised tests/audit.sql: 0/0/0/0, six triggers, under 7 GiB. D1 live audit pending. |
| Two-user live Passkey 1 to 8 | UNCERTAIN. Local browser runs use virtual authenticators. They are not hosted E2E. |
| External legal / trademark | Telecommunications Business Act, Payment Services Act, APPI and NE3XS trademark each UNCERTAIN. |
| Final verdict | FAIL for public launch. Owner-only test deployment. |

## Test coverage and release gates

Use sites/README.md commands. Token vectors 3 and award vectors 5 exact. U01–U06 covered to varying degrees by unit assertions including 64 frames with corruption rejection. U07 needs boundary testing. C01–C04 local promises exercise 20 spends, 10 ratings, opposite tips and close versus release, using synchronous SQLite transactions. C05–C06 require concurrent cursor and lease validation. S01–S05, S07 have partial local evidence. S06 and S08 require further adversarial tests. Security headers are set at Worker level. No independent penetration test.

Production cutover remains pending. Confirm legal gates, deployed security and resource tests, custom domain TLS, the DNS owner and operational responder. Use an isolated clean production database, no preview accounts. Derive RP ID from the final HTTPS hostname ne3xs.com. Complete the one-time owner bootstrap and remove the secret. Recheck health, access isolation, backups, retention and rollback before opening registration.
