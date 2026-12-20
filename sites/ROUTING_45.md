# Routing v45 vs v44

ChatGPT Sites production ne3xs.com, source 88eeefc85ae354a4cd1a8d6f3bf885dd610eff5e. Prior portable runtime 426d74c6d0bcf262f11b69fbc52828946ea6c1a0.

Routing now uses response history, adaptive fan-out, a bounded composing signal without text, topic history with newcomer exploration, capped EMP multipliers locked at assignment (1/1.2/1.5/2 at 0/15/30/60 seconds), and a penalty for consuming a scarce specialist's final slot. Follow-ups still prefer previous responders and admit others. An initial model regressed at 300 users and 60% participation. Allow up to two additional offers beyond ten for unanswered ordinary new questions after 60s with at least 44 spare candidates and no first-delivery backlog or budget pressure.

## Verification
From repository root run python3 scripts/verify_spec.py (reference schema only). In sites run npm run build and the following regression checks (26 passed). Final eligibility filter before LIMIT also checked with npm test and routing and relief again. Sites build passed. SQLite migration through 0019 preserved a synthetic pre-upgrade grant, integrity ok and no FK errors.

```sh
npm test
BUNDLE=1 node tests/public.mjs
BUNDLE=1 node tests/refill.mjs
BUNDLE=1 node tests/realtime.mjs
BUNDLE=1 node tests/metrics.mjs
BUNDLE=1 node tests/context.mjs
BUNDLE=1 node tests/economy.mjs
BUNDLE=1 node tests/pins.mjs
BUNDLE=1 node tests/delta.mjs
BUNDLE=1 node tests/relief.mjs
BUNDLE=1 node tests/along.mjs
BUNDLE=1 node tests/transport.mjs
BUNDLE=1 node tests/storage.mjs
BUNDLE=1 node tests/steady.mjs
BUNDLE=1 node tests/burst.mjs
BUNDLE=1 node tests/cohort.mjs
BUNDLE=1 node tests/routing.mjs
BUNDLE=1 node tests/scale.mjs
BUNDLE=1 node tests/replyload.mjs
python3 tests/first.py
python3 tests/browser.py
python3 tests/along.py
python3 tests/opfs.py
python3 tests/rtc.py
python3 tests/peer.py
python3 tests/stream.py
node tests/compare.mjs
for n in 100 300 500; do for p in .1 .3 .6; do BUNDLE=1 node tests/mix.mjs "$n" "$p"; done; done
```

## Model
100 seeds per profile, 20% asking over 60s, 3 slots, five topics. Each arm has 54,000 questions. Simplified dispatch and synthetic human behavior, no assumed EMP behavioral lift. Excludes the bonus sensitivity arm. Time is mean seconds for answered prompts. Misses are measured at 120s. Last column includes misses capped at 120s. These are tuning scenarios, not independent production forecasts.

```
people share version count seconds miss_pct offers_per_question capped_seconds
100 0.1 old 2000 44.32 21.05 5.86 60.25
100 0.1 new 2000 43.90 17.05 5.63 56.88
100 0.3 old 2000 28.99 1.40 5.78 30.27
100 0.3 new 2000 26.73 1.05 5.44 27.71
100 0.6 old 2000 26.20 0.25 5.39 26.43
100 0.6 new 2000 24.05 0.15 5.11 24.20
300 0.1 old 6000 48.77 13.50 6.66 58.38
300 0.1 new 6000 45.96 10.83 6.23 53.98
300 0.3 old 6000 28.83 0.88 5.75 29.63
300 0.3 new 6000 27.29 0.25 5.55 27.52
300 0.6 old 6000 25.81 0.08 5.37 25.88
300 0.6 new 6000 23.83 0.05 5.10 23.88
500 0.1 old 10000 51.26 8.45 6.77 57.07
500 0.1 new 10000 48.31 6.67 6.35 53.10
500 0.3 old 10000 28.67 0.91 5.72 29.50
500 0.3 new 10000 27.27 0.07 5.50 27.33
500 0.6 old 10000 25.43 0.13 5.33 25.55
500 0.6 new 10000 23.92 0.06 5.07 23.97
 ```

## Local submission load

Use the same mix script on both builds. Shared AMD EPYC 9V74 ~2.6 GHz Linux x86_64, Node 24.24.0 in-memory SQLite, two languages, 5 slots, simultaneous submission batch 20% of population. Nine repetitions per profile with order varied, some overlap with browser tests. Pooled 4860 submissions per version took 32.993 vs 35.967 seconds (147.3 vs 135.1 per second). This includes scheduling noise and is not an online connection limit. Separate scale run delivered 500/500 with 100 responders, queue boundary 1 accepted and 11 rate limited.

```
population share median_submissions_per_second_v44 v45
100 0.1 157 132
100 0.3 144 161
100 0.6 108 116
300 0.1 204 197
300 0.3 201 135
300 0.6 133 133
500 0.1 155 172
500 0.3 166 158
500 0.6 123 145
```

After browser tests, another six alternating repetitions per version at 30% participation gave 300-user medians 168 vs 136 submissions/s, 500-user 120.5 vs 135. The 300-user slowdown remains open. No claim of throughput parity.

## Production smoke test

Verified v45 client hash and health on https://ne3xs.com. Two independent Chromium 158 processes, 390x850 light and 1280x850 dark, same network, new virtual CTAP2 credentials, isolated test locale. Both registered and submitted questions while answering each other. Draft preserved. Four successive replies displayed. Follow-up reached previous responder with context. Composing indication appeared 6.45s after typing. Both closed questions and erased accounts, subsequent sync returned 401 twice as expected. First reply send to display 1.51–1.68s vs v44 1.17–1.31s. Four follow-on sends 0.60–1.77s vs 1.30–2.01s. Single paired run, no inference about human response time, other networks or production capacity.
