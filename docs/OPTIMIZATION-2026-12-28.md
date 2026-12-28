# Optimization review candidate — 2026-12-28 JST

**Historical checkpoint at a770823.** See [subsequent non-UI changes and measurements](BACKEND-2026-12-28.md) for fixes to second-wave dispatch, economics tests, request accounting experiments and updated release blockers.

**Overall UNCERTAIN. Do not deploy or merge to main.** Product scope: [baseline](PRODUCT_BASELINE-2026-12-27.md); conflicts: [reconciliation](SPEC_RECONCILIATION-2026-12-28.md). Machine-readable synthetic workload output: [results](optimization-2026-12-28-results.json).

## 1. Baseline and audit scope

Pinned main: `e07eee31550ab74ac20d23553492eea0ae513831`. A single public GET of ne3xs.com returned JS/CSS version hashes matching the baseline local build: client `483212e2172886ad4dba82b0f4682ac973266aff5eae39bcd7e5357b4ca3f72c`, CSS `c7915067a86db5c29eada8a446eea3a084479986c409eba30494ba0280502b09`. Server/runtime equality cannot be inferred from the asset hashes. No production load was sent, no live user data read.

Repository inventory: 472 tracked entries (231 tests/results, 62 UI components, 53 Drizzle files, 35 docs, 29 nexus files, 20 scripts, remaining framework/config/other). Static verifier inspected the legacy spec/schema checks. Focused review of live request paths, media and UI, not an exhaustive manual line-by-line security assessment of all 472 files.

| Domain | Reviewed / evidence | Decision |
|---|---|---|
| Product and UI | `nexus/index.html,ui.js,style.css`: plain post text, attach UI, answer DOM identity, arrival animation, read dwell, paused responder draft | Remove received-text animation only. Keep draft/history, view receipts, cost, response controls. Browser verification pending. |
| Routing | `api.mjs`, shortlist, dispatch, per-prompt guard, matching window, language tests | Reuse tokenization; preserve weights, exploration, random draw, candidate search, availability and assignment checks. Reject experimental index below. |
| EMP | `api.mjs`, `view-award.mjs`, `economy.mjs`, movements/receipt tests | Compute context bytes once; price/reward/ledger unchanged. No debt, no repricing, no deletion. |
| DB | Drizzle migrations, routing indexes, ledger/prompt receipt SQL, actual D1 counters | No migration shipped. Read/write reduction not established end to end. |
| Communication | Worker HTTP assets, socket/HTTP command tests, sync windows | HEAD returns no body for shell and static JS/CSS, immutable headers preserved. Existing WebSocket/polling, accounting and retry rules unchanged. |
| Media | `post-media.mjs`, R2/D1 storage test, format and ACL paths | Cancel oversized/broken input stream promptly, unlock reader; no retention/key/ACL/quota changes. Existing transport conflicts with legacy zero-storage rule; owner review mandatory. |
| Safety/auth | Session/revocation, blocked recipients, storage authorization, receipt idempotency, budget gate in targeted tests | No safety weakening. Live passkey, operational and legal gates still open. |
| Legacy/features | New non-adaptive, rating, opinion, DAG/context creation already rejected; prior game removal, general-file exclusion; old receipts and history | No broad removal of legacy schemas/components/EMP replica; dependencies and persisted data need further review. No full code audit claim. |

## 2. Implementation changes and failed experiment

- The client used CSS Highlight ranges, per-grapheme segmentation and animation frames to hide already received reply suffixes for up to ~1.8 s. Remove this artificial delay and related glow, listeners and fresh-answer tracking. Preserve full text safe escaping, row identity on wallet changes, audio and view-dwell reward code. Existing offline browser regression updated to assert full text immediately and in 105-card bursts; runtime Chromium executable unavailable in this environment, so this gate is unexecuted.
- EMP quote skips UTF-8 allocations for empty or >64-item contexts and encodes nonempty joined context at most once. Parity test compares exact old and new pricing across item/UTF-8 thresholds, emoji, modes and priority. No policy change.
- Routing score reuses shortlist-scoped tag tokens; computes intersection/union cardinality without constructing union arrays. Parity uses fixed random draw and verifies identical numeric scores. No changes in DB filtering or ranking semantics.
- Media stream length checks still precede writes; oversize/broken body cancels without awaiting a potentially stalled sender and releases reader. New tests prove cancellation, no writes on invalid data, and lock release. Existing integration verifies encryption/ownership/expiry/cleanup.
- HEAD response avoids preparing static response bodies; asset test verifies empty HEAD and immutable headers.
- Fixed preexisting shortlist test's stale timestamp: the captured statement uses a fixed request time. `unixepoch()-46` could still be inside the old bound cutoff after a second boundary; use 120 s stale in fixture only. No runtime change to 45 s presence policy.

**Rejected DB change:** partial active-answer ID index with pushed mode/active predicates. With 100k accounts (999 answerers), read rows for 16 candidates changed from 1567/1568/1717 to 1082/1082/2083; last pivot worsened. In dense active pools with rare JA availability, 817/818/867 became 198669/193771/298817, failing baseline tests. Removed migration and SQL changes before final build. Sparse population regression remains and final reads are identical to baseline (1567/1568/1717). No claims of DB-index improvement.

## 3. Measurement

Linux local workerd/Miniflare 4.20260515.0, Node 24.24.0, AMD EPYC 9V45 96-Core Processor (observed ~2596 MHz, not pinned or controlled). Same checkout dependencies and same compiled runner. One run per load condition; 104 prompts each; HTTP selected recipients only, concurrency max 512, WS connection batch 64. No real people, browser, network WAN, passkey, or production billing simulation. The account population is not active-user or simultaneous-connection capacity.

| Metric | Baseline | Candidate |
|---|---:|---:|
| JS gzip bytes | 45023 | 44108 |
| CSS gzip bytes | 17844 | 17606 |
| Combined gzip bytes | 62867 | 61714 (-1.83%) |
| 100k accounts / HTTP first reply p50 (ms) | 601.5 | 577.2 |
| 100k accounts / HTTP first reply p95 (ms) | 699.4 | 711.6 |
| 100k accounts / HTTP D1 reads | 66511 | 66444 |
| 100k accounts / HTTP D1 writes | 13047 | 13041 |
| 1000 WS / first reply p50 (ms) | 504.4 | 413.5 |
| 1000 WS / first snapshot containing reply p50 (ms) | 739.7 | 574.6 |
| 1000 WS / first snapshot containing reply p95 (ms) | 777.3 | 611.5 |
| 1000 WS / D1 reads (burst + reconciliation) | 113499 | 111564 |
| 1000 WS / answers | 203 | 198 |

10k HTTP account population: 209 answers, 104/104 answered, first reply p50 855.5 ms/p95 987.7 ms. 100k HTTP: 208 answers, 104/104 answered. 1000 WS: 198 answers, 104/104 answered, zero unexpected disconnects. All three candidate runs showed 0 wrong recipient, wrong payout, ledger net discrepancy, negative balances and balance mismatches in the runner audits. WS snapshot visibility is not DOM paint or human response. Baseline and candidate randomized routes yield different fan-out; a single trial does not demonstrate causal speedup. 100k HTTP p95 worsened 12.2 ms; time-to-first meaningful human answer remains unmeasured. Repeated controlled tests and real human participation are needed.

## 4. Reproduce and release gate

```sh
npm ci --prefer-offline --ignore-scripts --no-audit --no-fund
export CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false
python3 scripts/verify_spec.py
node --test tests/qa/{dispatch,skip-refill,sync-window,shortlist,language-pool,media-stream,optimization-parity}.mjs
node tests/qa/answer-seek.mjs ../ne3xs-baseline
for t in first-economy multi-answer boost-goals qa/signal-rank files-storage realtime transport; do node tests/$t.mjs; done
npm run build
node tests/qa/assets.mjs ../ne3xs-baseline
WORKER=1 node tests/qa/scale.mjs . 10000x104 targeted
WORKER=1 node tests/qa/scale.mjs . 100000x104 targeted
node tests/qa/live-scale.mjs . 1000x104
node tests/qa/worker-sync.mjs dist 4
CHROME=/path/to/chromium python tests/qa/reply_render.py ../ne3xs-baseline/nexus/ui.js
```

- Baseline focused suite 25/26 (fixed stale test fixture described above). Candidate focused suite 30/30, 7 additional named scripts returned success; compiled build, asset test and local four-account sync 12/12 passed.
- Historical `tests/economy.mjs` cannot complete because it references missing `dist/worker.mjs` (current build is `dist/server/index.js`). No false PASS; first-economy, boost-goals and ledger load audits do pass. Full historical suite incomplete.
- Offline Chromium UI failed to start because `/usr/lib/chromium/chromium` is missing. No UI, actual device, or live multi-passkey PASS.
- Rollback: this candidate is code/docs only; no schema migration. Keep main/production pinned; reject or revert the isolated candidate commit if any regression. No user data migrations.
- Remaining: complete code/security review of legacy and live paths; resolve media storage and economy specification divergence; rerun browser tests and real separate passkey contexts; measure realistic active workload, human useful answer quality and unanswered rate; determine DAU/MAU, concurrency/traffic distribution, time threshold and budget. Pending queue ceiling 500 and estimated ~425k monthly hits (zero DB size) remain unchanged. Do not bypass limits for scale tests. Production release remains UNCERTAIN.
