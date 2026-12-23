# v103 — settlement and delivery

Sites baseline 0bfd4ec, candidate a831640. GitHub parent 7eef262. Shared changes applied to the two existing transports independently. No database migration or price change. Rollback by restoring Sites 90 and reverting the GitHub release. Never reverse previously earned rewards.

Single receipts remain supported. A client may include up to 11 distinct additional response IDs in viewed.also. Each counts toward the original rate limit. The owner is authenticated for the whole set. The per-row award checks and unique index still apply. One atomic D1 batch records the idempotency receipt and inserts all eligible movements. Browser coalescing is 60 ms after the existing 800 ms dwell test. Answer commits remain independent to protect first-answer latency. Concurrent notifications collapse to a single dirty hint while a read is due. Hints carry no content, are local to a DB binding in one Worker isolate and never replace authorization. The polling fallback is still necessary between isolates. The supply check stops once free capacity exceeds outstanding demand for a single language.

## Evidence

See tests/results/v103.json. Node 24.24, EPYC 9V74 shared CPU without clock pinning, local Miniflare D1 schema 43. Excludes setup and audit. Ranges overlap and no production latency claim is made.

* Four independent Chromium passkey contexts, localhost WSS Worker adapter. Two normal runs per version. First answer including scripted interaction median 5.614 to 0.386 seconds, second including an intentional 5.5-second wait 6.748 to 5.827. Total replies 3 on two prompts per run, rewards 3, ledger difference zero. Median reads 1515 to 1003, writes 285 to 235.5, statements 190 to 110. All three targets remain open. The three views arrived separately. Offline asker recovery passed in a separate run.
* Five API batches per version. Eight paid questions at once, 96 scripted responders with at most one reply each, initial wave concurrent and remaining pulls sequential. Median of first-wave sync medians 948 to 910 ms. Candidate batch medians ranged from 824 to 1314 ms. All 40 prompts per version answered. 96 replies and 96 unique awards per batch, 24 EMP fees, net user supply +72 EMP, ledger balanced. Candidate grouped views up to 12 per owner, an optimistic batching scenario. Median reads 167498 to 80870, writes 5012 to 4760, SQL 1809 to 1558. Two extra individual-view runs used 4961–5007 writes and 1809–1811 statements. The read savings persist with separate views. No change to the amount paid by the asker per additional response.
* 13 regression scripts and spec verifier succeeded on GitHub candidate. Site API also passed the injected mid-award failure, mixed authorization, concurrent overlap, replay, pause and rate tests using the schema 43 laboratory fixture. Production multi-isolate and multi-account checks remain UNCERTAIN.

## Commands

Scale arguments refer to sibling Sites source snapshots. Browser tests used the lab LAB102 adapter with a temporary local certificate and CHROME pointing to Chromium.

```sh
npm run build
python3 scripts/verify_spec.py
for t in safety88 feed95 metered incremental88 routing sync-metrics delta realtime transport priority102 settlement103 pool96 worker96; do COMPACT93=1 CURRENT_ONLY=1 node tests/$t.mjs; done
node tests/settlement103.mjs cand103
for v in cand102 cand103 cand103 cand102 cand102 cand103 cand103 cand102 cand102 cand103; do
  if [ "$v" = cand103 ]; then export BULK=1; else unset BULK; fi
  node tests/scale103.mjs "$v"
done
unset BULK
for i in 1 2; do node tests/scale103.mjs cand103; done
export WORKER97=1 NO_POOL=1 V96=1
for q in cand103:2 cand102:02 cand102:03 cand103:3 cand103:14; do LAB102=${q%:*} python -u tests/run92.py new "${q#*:}"; done
```
