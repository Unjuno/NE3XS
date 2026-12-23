# v105 • D1 cost per two free questions

Starting points are GitHub main f83094c and Sites v92 a866d48. GitHub retains its separate pooled transport. Sites uses its deployed adapter. No schema, pricing, routing fan-out, cap or grant changes.

## What changed

* Session validity and the minute bucket remain in the same D1 statement. The active account check moves to the returned actor projection for individual requests. A disabled account with a live session can consume its own quota but receives no actor and no operation. Grouped sessions retain the existing actor binding.
* A socket prompt receipt already carries its ID. The stream_ask trigger invalidates all owner snapshots. Omit the redundant owner event on subscribed transports. Keep HTTP events and all reply notifications.
* A newly delivered, owned adaptive prompt can suppress a redundant sweep for at most five seconds after observation when no other offer is available. A responder holding fresh work can defer global expansion. Unserved work and stale leases retain recovery paths. No skipped sweep advances the last pulse.
* With local socket hints, coalesce an Ask switch with an immediate prompt. Wake on notifications and retain a two-second polling fallback while awaiting the first reply. Avoid sending a composing lease on immediate submission (200 ms debounce). Occupied inboxes can wait eight seconds between fallback reads. Cross-isolate wakes can be missed, so monitor actual delivery tails.
* Single view receipts share authorization, eligibility and payment checks with batches but avoid ranking windows. A single transfer beyond the base cap requires escrow funds and the existing transfer checks.

## Evidence

See tests/results/v105.json. Browser times are seconds from scripted send through first visible answer, including test interaction. Each of two different askers spends a free slot. Q2 includes an intentional 5.5 second draft hold. The measured interval starts after registration and initial synchronization and includes answer submission, owner view receipts and subsequent sync through the test audit. Raw fixture reads for auditing are excluded. The scripted result must be two replies and one reply, no empty question, three unique rewards, 3 EMP in user wallets, minimum zero and zero ledger sum. Standby uses four Chromium contexts plus 100 distinct authenticated WSS connections with one initial sync, left open without additional polling. These are not 104 active browsers. Outages cut the responder first and then the asker in independent runs.

AMD EPYC 9V74, variable clocks, Node 24.24.0, Miniflare 4.20260515.0, D1 schema 43, local TLS and WSS with a Node Worker adapter. Chromium 158.0.8127.0, software passkeys, two 390x844 and two 1280x844 contexts. Cost is the sum of statement metadata including writes to indexes and triggers. Trials are descriptive and do not establish production latency, organic response rates, or a worst-case budget. The first baseline run overlapped the end of an earlier recovery trial. Standby runs used CPUs 4-8, other jobs could run concurrently. The earlier prototype with immediate typing hints is retained separately.

For active load, tests/scale105.mjs runs the API against local D1 with 2 free askers and 102 scripted responders or 8 paid askers and 96 responders. First assigned responders run concurrently, then remaining pulls are sequential. Owners confirm views in groups of up to 12. The API interval excludes setup, audit and final closure. Times are milliseconds through the first owner sync. Three full runs per configuration, eight additional free first-wave runs per version. The latter contain no settlement or close. These HTTP runs preceded the socket-only timing refinements. No browser-side delay or WebSocket checkpoint participates in this path.

## Reproduction

Use adjacent clean Sites snapshots named cand104c and cand105 with dependencies and npm run build in each. Run from this repository with Playwright, CHROME pointing to Chromium, a temporary local TLS key and certificate at ../bench92/key and ../bench92/crt, and ../bench102 created for local output. Only publish aggregate measurements. Never commit TLS material or raw traces.

```bash
npm run build
python3 scripts/verify_spec.py
for t in safety88 feed95 metered incremental88 routing sync-metrics delta realtime transport priority102 settlement103 pool96 worker96 rewards104; do
  COMPACT93=1 CURRENT_ONLY=1 node tests/$t.mjs || exit 1
done
export WORKER97=1 NO_POOL=1 V96=1
for v in cand104c cand105; do
  for i in 004 005 006 007 11 14; do
    BACKGROUND=0 LAB102=$v taskset -c 0-8 python -u tests/browser105.py new "$i"
  done
  for i in 0003 0004 0005; do
    BACKGROUND=100 LAB102=$v taskset -c 4-8 python -u tests/browser105.py new "$i"
  done
  FREE=1 BULK=1 taskset -c 0,3 node tests/scale105.mjs "$v" 2 3
  FREE=1 FIRST_ONLY=1 taskset -c 5,6 node tests/scale105.mjs "$v" 2 3
  FREE=0 BULK=1 taskset -c 0,3 node tests/scale105.mjs "$v" 8 3
done
BULK=1 taskset -c 0,3 node tests/scale105.mjs cand105 8 5
```

Leading zeros distinguish output files. Odd and even numbers alternate the mixed viewport assignments. Run 11 disconnects the responder and run 14 disconnects the asker. Rollback uses the v104 application and preserves the ledger. Live multi-user E2E remains unverified. A public asset check alone does not validate production transactions.

## Release measurements

Sites source afb112c. Local regression scripts and the spec verifier completed without errors. Read, write and statement figures cover a complete scenario. The two outage cases are individual observations. Times include the Q2 hold.

| Browser scenario | Runs | First, ms | Second, ms | Answers | Rows read | Rows written | SQL |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| cand104c-normal | 4 | 393.0 | 5818.8 | 3 | 1089.0 | 235.0 | 112.0 |
| cand104c-standby | 3 | 394.1 | 5864.9 | 3 | 1090 | 235 | 112 |
| cand104c-outage 11 | 1 | 432.1 | 6035.8 | 3 | 1106 | 236 | 116 |
| cand104c-outage 14 | 1 | 1311.3 | 5847.6 | 3 | 1102 | 236 | 116 |
| cand105-normal | 4 | 370.7 | 5826.4 | 3 | 785.5 | 211.0 | 78.0 |
| cand105-standby | 3 | 350.3 | 5848.1 | 3 | 785 | 211 | 78 |
| cand105-outage 0011 | 1 | 420.9 | 5859.5 | 3 | 799 | 212 | 82 |
| cand105-outage 0014 | 1 | 1429.6 | 5933.6 | 3 | 806 | 222 | 85 |

The 104 active-account free workload produced 102 replies, no empty questions, 6 issued EMP and no fees in each full trial. Three full-run first-wave medians were 257 ms for v104 and 264 ms for v105. Including eight extra first-wave trials per version gives 240.5 and 216 ms. This reversal shows timing uncertainty. Full D1 medians were 88,105 / 3,798 / 1,512 and 87,881 / 3,795 / 1,516. These include 102 responses and receipts. The browser budget does not describe this throughput case.

Eight paid questions produced 96 replies, 24 issued and 24 spent. D1 medians were 77,264 / 3,978 / 1,513 and 77,107 / 4,001 / 1,517. The 5 EMP budget check added 16 transferred EMP without extra issuance. No ledger difference or materialized balance mismatch was found.

