# v104 — unlimited replies and capped rewards

Sites v91 (a831640) versus release a866d48, GitHub parent 711c948. No schema migration. The existing routing window, eligibility rules, one reply per person and priority-only boost remain in force.

New questions earn at most three 1 EMP awards funded by issuance, including free questions. Each author can receive only one on a given question. Order is determined by accepted eligible view receipts, including the order inside a group. Concurrent requests serialize in the database. This is evidence of a client receipt, not proof of human attention. Users may keep answering after the reward pool is exhausted.

The price button opens a per-question maximum, in whole EMP. Optional prompt.maxSpend includes the base fee, extension and maximum priority fee. Omission means no discretionary spending. The remaining amount is reserved at submission. An unused priority fee is not reassigned. Sponsored awards transfer 1 EMP each from the question escrow to the respondent. Voluntary tips are separate. The existing transfer gate and 50 EMP rolling daily recipient limit for accounts under seven days apply. Unspent funds return on close or in the next eligible cleanup after expiry. The expiry process is traffic-driven. The question policy marker is retained in limits until expiry. Open questions without a marker preserve their old terms. Legacy bounties remain distinct.

For emergency recovery retain policy-aware settlement and escrow refund handling. Pause EMP mutations before any rollback to code that does not understand these reservations. Do not rewrite ledger entries. Existing reservations must not be exposed as legacy discretionary bounties.

## Validation

See tests/results/v104.json for sanitized run data. cand1033, cand104c3 and cand104c5 identify 104-account scenarios with respective maximum spend 3, 3 and 5. cand103 and cand104c are the four-context browser runs, and paid4 covers the single paid question with three responders.

Container with AMD EPYC 9V74, clock not pinned, Node 24.24, Miniflare D1 schema 43, Chromium WSS adapter. Some jobs ran concurrently. API comparison uses eight concurrent paid questions and 96 scripted responders. Initial assigned replies run concurrently, later pulls are sequential. Each person sends at most one reply. Owners confirm all views in groups of up to twelve. Timing is the median of the first-wave owner sync medians. Setup, audit and final close/refund checks are outside the measured D1 interval. Four-browser tests cover two free questions, deliberate 5.5 s hold on question two, and separate offline recovery. The additional paid four-account API trials close the prompt and check the returned balance. No extrapolation to organic participation or public-network latency.

The candidate passed the 14 commands below, the spec verifier, builds, and isolated fault and boundary checks. A mobile UI check set 5 EMP from a balance of 10, disallowed 11 and verified an escrow hold of 2. Full multi-user production E2E remains UNCERTAIN.

```sh
npm run build
python3 scripts/verify_spec.py
for t in safety88 feed95 metered incremental88 routing sync-metrics delta realtime transport priority102 settlement103 pool96 worker96 rewards104; do COMPACT93=1 CURRENT_ONLY=1 node tests/$t.mjs; done
node tests/rewards104.mjs cand104c
for x in 103:3 104c:3 104c:5 104c:3 104c:5 103:3 104c:5 103:3 104c:3; do BULK=1 taskset -c 1,2 node tests/scale104.mjs cand${x%:*} 8 ${x#*:}; done
for x in 103:3 104c:3 104c:5 104c:5 104c:3 103:3 104c:3 103:3 104c:5; do ACCOUNTS=4 BULK=1 taskset -c 3,4 node tests/scale104.mjs cand${x%:*} 1 ${x#*:}; done
# Local LAB102 browser adapter with temporary TLS files and CHROME set
export WORKER97=1 NO_POOL=1 V96=1
for q in cand104c:4 cand103:04 cand103:05 cand104c:5 cand104c:14; do LAB102=${q%:*} python -u tests/run92.py new "${q#*:}"; done
```


## Results

The first candidate (997f9f5, preOptimization in the evidence file) took longer to deliver first replies. In six first-wave runs with CPU affinity 1,2 the median was 939.25 ms on v103 versus 974 and 1080.75 ms. We consolidated the prompt debits and deferred redundant global work on fresh delivery reads. The ordinary pulse remains due. Older unanswered work, waiting first delivery, typing, stale presence and recovery keep the original path. Final full trials below use three runs per API arm, two runs per browser arm. Medians are descriptive, not a production speed forecast.

| Scenario | v103 | v104 standard | v104 maximum 5 |
|---|---:|---:|---:|
| 4 accounts, First reply ms | 265 | 167 | 168 |
| 104 accounts, First reply ms | 1260.0 | 807.0 | 791.0 |
| 4 accounts, Replies | 3 | 3 | 3 |
| 104 accounts, Replies | 96 | 96 | 96 |
| 4 accounts, Unanswered | 0 | 0 | 0 |
| 104 accounts, Unanswered | 0 | 0 | 0 |
| 4 accounts, Minted EMP | 3 | 3 | 3 |
| 104 accounts, Minted EMP | 96 | 24 | 24 |
| 4 accounts, Question fee EMP | 3 | 3 | 3 |
| 104 accounts, Question fee EMP | 24 | 24 | 24 |
| 4 accounts, Sponsored EMP | 0 | 0 | 0 |
| 104 accounts, Sponsored EMP | 0 | 0 | 16 |
| 4 accounts, Refund EMP | 0 | 0 | 2 |
| 104 accounts, Refund EMP | 0 | 0 | 0 |
| 4 accounts, Rows read | 628 | 676 | 711 |
| 104 accounts, Rows read | 79573 | 76792 | 78878 |
| 4 accounts, Rows written | 188 | 188 | 198 |
| 104 accounts, Rows written | 4741 | 3974 | 4235 |
| 4 accounts, Statements | 90 | 87 | 87 |
| 104 accounts, Statements | 1562 | 1513 | 1507 |

Gross asker spending includes sponsored transfers. These transfers do not remove EMP from circulation. Daily free questions still allow new net issuance. The browser scenario used two free questions, 3 replies, zero unanswered, 3 minted, no fee, no funded rewards. First and second times in seconds, then rows read / written / statements.

* cand103 0.386, 5.987 s, 1015.0 / 231.5 / 112.0
* cand104c 0.407, 5.936 s, 1086.0 / 236.0 / 112.0
