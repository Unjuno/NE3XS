# v102 · Open routing and priority-only boost

Sites baseline 0a0effb, candidate 0bfd4ec. GitHub parent dc8cfcb. The two backends have different existing transport code. Apply only the equivalent routing, diagnostic binding and UI changes to each. No migration. No experimental Durable Objects changes. To roll back, redeploy Sites version 89 and revert the corresponding GitHub commit. Preserve already committed ledger entries.

Adaptive second waves no longer stop at a lifetime count. Keep open deadlines, the 5–30 minute spare-capacity window, pending-invitation concurrency control, first-response preference, capacity, blocks and replay protection. A paid boost only moves a question ahead when the existing lottery and guarded transaction succeed within a shared matching window. No spare delivery purchase. Existing receipts are preserved. The test forces a winning ticket and checks SQL independently. Live win probability across isolates is unmeasured.

## Container evidence

AMD EPYC 9V74, clock not pinned, shared CPU, Node 24.24, local Miniflare D1 schema 43. See tests/results/v102.json. The site and base102 labels denote the same baseline source. No production load test. No inference about natural participation.

* Four independent Chromium passkey contexts, local Worker adapter over WSS, two normal runs per version, two questions per run. First visible answer median 5.760 to 5.377 seconds including scripted operations. Question two includes an intentional 5.5 second hold and rose from 6.370 to 6.665 seconds. Three replies and three unique view rewards per run. Median queue-phase rows read/written and SQL statements 1572.5/291.5/194.5 to 1500/282.5/187.5, excluding registration. Candidate offline asker recovered all replies with zero ledger discrepancy.
* Five batches per version, eight concurrent paid questions, 96 scripted responders each answering at most once. Initial assigned responders run concurrently, remaining accounts pull in sequence. First-wave owner sync median of batch medians 1052.5 to 957 ms (22 of 24 first-wave timings in the first three baseline batches, then 16 of 16, versus 40 of 40). Missing first-wave samples are excluded from latency. Final unanswered 1/40 to 0/40. Overlapping timings preclude a reliable speedup claim. D1 measured across application operations through views, excluding setup and audit. Median 40 to 96 answers, 360843 to 167071 reads, 2683 to 5001 writes, 1255 to 1819 statements. Total issuance at full viewing 40 to 96 EMP per median batch, question fees 24, net user supply +16 to +72. No reward rate change. Ledger sum zero in every run. Monitor absolute issuance, writes and request quotas. The extra audit columns were added for the last two runs. An earlier candidate left one unanswered in a batch. Prefer less busy recipients at commit to reduce collisions.
* Local checks only. Production multi-account E2E remains UNCERTAIN.

## Checks

Run from the checkout with dependencies installed. Scale arguments name sibling source directories. Omit the argument to exercise this checkout. Browser runs used the container LAB102 adapter with built sibling Workers, temporary TLS credentials and Playwright Chromium.

```sh
npm run build
python3 scripts/verify_spec.py
for t in safety88 feed95 metered incremental88 routing sync-metrics delta realtime transport priority102; do COMPACT93=1 CURRENT_ONLY=1 node tests/$t.mjs; done
for v in site cand102 cand102 site cand102 site base102 cand102 cand102 base102; do node tests/scale102.mjs "$v"; done
export WORKER97=1 NO_POOL=1 V96=1
for q in base102:7 cand102:7 cand102:8 base102:8 cand102:14; do LAB102=${q%:*} python -u tests/run92.py new "${q#*:}"; done
for i in 5 6; do DESIGN90=1 LAB102=cand102 python -u tests/run92.py new "$i"; done
```
