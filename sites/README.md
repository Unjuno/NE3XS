# NE3XS · Sites runtime

This directory is the D1 deployment variant. The repository root retains the PostgreSQL reference and its verifier. See ../docs/SITES_RUNTIME.md for the agreed architecture change and release limits.

See [the v44 release measurements](PERFORMANCE_44.md) for the production walkthrough, isolation tests and burst benchmarks.

## Reproduce
Use Node 24, npm, Python 3 with Playwright, and a recent Chromium with CTAP2 support.

    npm ci --ignore-scripts
    npm test
    node tests/burst.mjs
    npm run build
    CHROME=/absolute/path/to/chromium python3 tests/browser.py
    CHROME=/absolute/path/to/chromium python3 tests/opfs.py
    CHROME=/absolute/path/to/chromium python3 tests/rtc.py
    CHROME=/absolute/path/to/chromium python3 tests/peer.py

The browser test uses two disposable virtual authenticators, HTTPS requests intercepted in the test contexts and a SQLite adapter. It creates no production users. The RTC and peer harnesses start a loopback-only STUN fixture. The peer test exercises two signed-in browser contexts against the bundled Worker, checks received PNG and WAV hashes, and verifies playback. It cannot certify cross-network TURN. Never connect tests/db.mjs or tests/stdio.mjs to a deployed Worker.

## Hosting

The entry point is worker/index.ts. It imports static files as raw strings. Use the Sites Vinext starter with D1 binding DB, preserve the target Site's own project ID and enable the built-in drizzle migration copy. Overlay worker/index.ts, nexus/ and drizzle/ from here. Install the three pinned production dependencies in package.json. Build with the Sites build helper. Verify migrations before any deployment. Do not reapply an existing migration. The portable npm build produces a Worker module and migrations for testing, not an authenticated Sites upload. Never store credentials in Git. Use a stable HTTPS host for passkeys. Signups use the request origin as RP ID and require a new passkey when the hostname changes.

## Operations

Guests can draft before signup. Only an explicit send intent may resume after authentication. The server checks age consent at signup. Extra EMP costs still require confirmation. The interface uses automatic routing. Other delivery types remain in the API for compatibility. The Answer screen sets three slots on entry, increasing up to five based on the last 15 minutes. Background tabs stop syncing and availability expires after 45 seconds.

The public /#terms and /#privacy pages work without login. The app has no admin, owner binding or support inbox. Old support data is cleared on the existing 30-day schedule. Reports are recorded only, with no individual review. Blocking is separate. Account deletion requires a passkey. Use python3 tests/first.py after npm run build to test signup from a draft, cancellation, consent, the removed endpoints and erasure.

## Hosted smoke test

tests/hosted.py uses two virtual passkeys and real HTTPS requests. It writes accounts, ledger records, messages, a block and a report. Use a disposable, isolated deployment with synthetic data. Set NE3XS_TEST_ORIGIN to the full HTTPS origin, NE3XS_CREATE_TEST_ACCOUNTS to its bare hostname, and CHROME to a Chromium executable. Run python3 tests/hosted.py. It checks browser registration and calls the same-origin API for most actions. The harness expects a clean routing queue and demand sufficient to earn 5 EMP from its first long reply. Pre-existing traffic and grant restrictions affect the results. This test does not certify physical hardware or the full eight acceptance cases.

## Online attachments

Both peers must review the transfer. The default transport is a one-time HTTPS rendezvous via https://ppng.io (external public Piping Server, no paid fallback or guaranteed uptime). After consent each side derives separate route and AES-GCM keys via ephemeral P-256 ECDH and HKDF-SHA256. The authenticated context includes link ID, reply, MIME and size. Neither file bytes nor the rendezvous URL are sent to the application API. D1 holds metadata, phase and public keys. This trusts NE3XS for signalling. The relay can observe IP, timing, size and ciphertext. Its operation and retention cannot be independently guaranteed. Both clients buffer at most one selected file per transfer, limited to 10 MiB plus protocol overhead and decoded previews. Confirmation requires authentication and media parsing in the receiving app. A receipt is not proof a human viewed the file.

Run npm run build then python3 tests/stream.py for two local browsers with an intercepted relay. BUNDLE=1 node tests/scale.mjs exercises the bundled worker with SQLite, 500 simultaneous asks, 100 responders, 500 replies and five waves of 100 signalling pairs. No external relay load or live user traffic is generated. The harness forces heartbeat eligibility and uses scripted answers. Wall times are not a production SLA.

### Optional direct transfers

After a reply, both people open the same live question. The asker uses the reply menu and the respondent uses the question menu. Choose an image or audio clip up to 10 MiB. Select Direct. The recipient reviews and accepts before either browser starts ICE. TURN is unavailable. Direct peers may learn IP addresses, and original metadata can reveal location. The default STUN server is stun.l.google.com:19302. Only use trusted overrides. If direct connectivity fails, the transfer stops without uploading a file. The preview is temporary and clears on navigation.

In direct mode migration 0006 stores invitation metadata and short-lived SDP. Expired links are excluded at read time and purged on invitations and periodic maintenance. Completed transfers request immediate deletion. Image and audio clip flags are enabled in nexus/media.mjs, while calls, generic files, video and screen sharing remain disabled.

## Delivery and inbox

Migration 0007 adds an atomic 500-question ceiling and routing indexes. On first delivery the adaptive path tries one recipient. A capacity race advances through the same ranked shortlist in groups of 4, 12 and up to 48 more candidates. The guarded insert admits at most one. Block, skip, cap, expiry, language and early-stop checks still apply. Background sweeps prioritize unassigned questions before expanding to 3, 6 and 10. A reply releases capacity. New follow-ups are adaptive prompts. Migration 0009 retains the preferred respondent internally. The original question and selected answer are included for everyone receiving the new prompt. The prior respondent gets first preference if eligible, including before candidate sampling, and up to two others can receive it immediately. Old exclusive conversations stay exclusive. Old unicast follow-up submissions are rejected to avoid broadening their recipients. Answered conversations stay accessible in the sidebar and a collapsed section.

The synthetic burst test submits 120 prompts across two languages, checks delivery to 40 responders with 3 slots each, matches 120 scripted replies to the original askers, and races 12 requests for the last slot. The in-memory SQLite adapter cannot measure production network latency or human response quality.

Asker portraits and avatar endpoints have been retired. Old numeric preferences are no longer read. A device clears its old thumbnail when that account next synchronizes. The per-question geometric responder mark remains independent of profile information.

### First delivery and HTTP cost

Migration 0018 adds a small transactional index for unanswered adaptive prompts without an active recipient. Only the prompt reference and expiry are stored. A successful offer removes the row. A last skip restores it if the prompt is open and unanswered. An indexed expiry filter and the existing GC remove stale work. On a reply, a forced join order starts from this index and verifies current eligibility against source tables. The global sweep and the previous-responder preference still run. Existing aliases, including skipped recipients, are excluded when assigning four hexadecimal digits. A collision retries with a per-prompt HMAC suffix. The unique constraint guards competing inserts.

On the HTTP signup, prompt, reply and sync paths, the UTC meter shares the session preflight. Early denials also count. The signup challenge can be created or consumed only when the network limit write succeeds in the same batch. No identity, key or conversation is used in the share preview. The sitemap lists only the public landing page.

Run node tests/public.mjs and node tests/refill.mjs after the portable build. For local benchmarks use BUNDLE=1 node tests/scale.mjs and BUNDLE=1 node tests/replyload.mjs. Both use temporary in-memory SQLite databases and synthetic accounts.

### Conversation path

Migration 0010 tracks authors of included answers privately for block checks. Migration 0011 adds the purchased level, pins, and only the omitted parts of the selected conversation path. This data follows prompt cleanup and is not sent in ordinary recipient sync. The owner can retrieve it through GET /api/context/path with the parent and reply references. The server verifies ownership, path membership and the selected level on submission. Answers from unselected branches are excluded.

In Follow up, open Pins & capacity. Pinning retains a full question and its selected answer as one exchange. Standard includes 16 exchanges or 32 KiB of UTF-8 text. Extended gives 32 or 64 KiB for 3 EMP. Ultra gives 64 or 128 KiB for 8 EMP. Upgrading from Extended costs 5 EMP. The level and pins apply to the new child and its descendants, not sibling branches. A pin that cannot fit is rejected. Pinned exchanges, the first turn and the latest turn take priority. Non-pinned oversized endpoints may be clipped. The preview indicates omissions. Older context already discarded, expired or beyond the Ultra reserve cannot be recovered. Manual quotes on new questions use the same byte and message thresholds, priced per question.

Run npm run build, npm test, node tests/context.mjs and node tests/pins.mjs. The last two cover legacy clients and 37 turns with selected paths, late entry, pinning, omission, restoration, authorization, pricing, replay and rollback. BUNDLE=1 node tests/scale.mjs checks queue capacity with an isolated worker.

### Context retention (0012)
New continuations keep a bounded path of selected response IDs and visible clipping ranges. Only the visible slice is hydrated on sync. Older snapshots migrate lazily through a shared seed when continued. Standalone manual quotes still belong to the submitted question. Keep source text until the last referencing question expires plus 24h, then clean up on activity (15-minute lease). Report snapshots have their own retention. After 8 days beyond expiry, roll scrubbed threads into aggregate responder statistics in batches of 500. Identity, audit and ledger storage still grow. Inspect only storage_checks for the last GC size sample (bytes, nullable) and 70/80/90 pressure band relative to the application budget of 10 GB per site (decimal).

Run npm run build and node tests/storage.mjs for five isolated runs per message length (20 pairs). Columns are character count, run index, peak growth, live page growth after retirement, allocated growth after retirement, all sizes in bytes. SQLite may reuse free pages without shrinking the file.

### Adaptive operation (0013)
One market sample per minute on activity. Demand, visible answer capacity and 24-hour question/award counts set the base price (0–10 EMP). Continuations round half up. Standard extras remain separate. The server rejects stale quotes without debiting. The reward multiplier uses 24-hour mining and utility sinks and is bounded by the existing transaction limits. Initial grants, escrow and tips are outside this feedback loop. Relay invitations lock in 0–2 EMP, debited from the sender only on the recipient's verified receipt transition. Direct transfers remain free. An answered adaptive question no longer consumes a waiting slot.

Authenticated same-origin WebSockets multiplex sync and peer reads plus a narrow set of idempotent prompt, reply, mode, skip, rate and close commands. They recheck session and operation authorization and reuse the same idempotency key on HTTP retry. HTTPS fallback and hidden-tab pauses apply. The UTC request_meter tracks worker HTTP requests including upgrades. It does not measure provider billing or other sites. Estimate assumes one 125-credit allowance less 50 for storage base and custom domain, 150/GiB-month using current allocated bytes and 15/100k requests. Slow HTTP fallback at 55/72% or ahead of pace. Pause new authentication options, invitations and prompt admission at 85% of remaining traffic allowance. Existing sessions can still perform essential actions. Persistent storage alone can exhaust the estimate at 512 MiB. This protection is not an account spend cap. Check actual terms at https://learn.chatgpt.com/docs/sites/usage-and-cost .

Run node tests/economy.mjs after npm run build. Five fixed synthetic demand levels over 365 days, 120 tokens and five stars, 80% effective routing price, no behavioral model, no starter grants or individual mining limits in the aggregate projection. Separate integration checks cover actual transactions and receipt races.

New accounts get the first two base fees waived during the first 24 hours at normal budget pressure. This does not change grant eligibility, extras, or any media price. The eligibility guard is checked inside the same transaction as the post.

### Delta sync
Socket reads accept an optional third field for the client's last applied version. Every read checks the database session and rate limit. Migration 0017 adds a private revision per user. A quiet WebSocket tick can reuse the exact acknowledged base for up to five seconds when cursor, wait target, account revision, erasure epoch, prices, pressure, media invitation, eligibility and mode still agree. A due heartbeat or an expiring snapshot prevents reuse. The normal path runs presence, routing and an authorized snapshot. A new subscription or a cold connection starts with a full snapshot. The socket retains per-connection fingerprints and row order, never old chat bodies. The first frame or a version or account mismatch sends a complete snapshot. A timestamp means no change. Changed lists use previous indices for retained rows, full objects for changed rows and implicit removal by omission. Events are independent of the timestamp. HTTPS fallback compares a scoped digest and returns a small acknowledgement on unchanged reads. Legacy clients retain full snapshots. A short background grace period and role changes keep the socket open. Logout, authentication and page exit disconnect it. Run node tests/delta.mjs and node tests/realtime.mjs for decoder races, quota, revocation, isolation, fallback and encoding checks. The browser distinguishes the last decoded WebSocket version from the version applied to the current view. A later tick can recover a superseded reply-only or wallet-only update. The client shortens repeated wait paths only on the same socket. The first 90 seconds after a reply have a shorter refresh interval on a healthy foreground socket. While a new socket is still opening, the same loop can also shorten its HTTPS interval for an unanswered question in the foreground. Stop after eight accelerated ticks or ten seconds on that connection and skip this option under budget pressure, offline or during transfers.

Guest HTML skips the anonymous sync. A signup requested from the current UI returns the grant and registered key from its own transaction. Only an explicit, uncancelled submission resumes. After commit, normal free posts show the server receipt while matching is checked separately. The same unsent draft retains its idempotency key in memory after a lost receipt. Resetting the draft or reloading the page ends this retry window. The server still checks session, participant access, balance and pricing.


### Capacity and live measurements

See [500 DAU](CAPACITY_500.md) for the 2026-12-20 release and scenarios. The socket refreshes pressure on activity after one minute and renews after twenty. Soft pressure preserves the live cadence. Acknowledged invalidations can retire after one minute, remaining invalidations after one day. Authorization is recomputed from the source tables. Ledger entries are still immutable. New application-generated transaction keys use compact 128-bit random identifiers. Rate-controlled demand premiums only affect eligible work and taper as mining overtakes utility consumption.

### Answer while waiting

An active Ask view may add its open prompt ID as the wait parameter on the existing sync request. A device setting disables this. The server checks that the caller owns the unanswered prompt. On first entry and at the presence refresh it offers at most one pending adaptive assignment, rechecking the same conditions at insertion. A block, self-match, incompatible language, closed or expired question, blocked quote author, full wave or earlier assignment prevents delivery. There is no global transition to Answer. Swiping left or choosing Next skips the invitation. Explicit Answer mode still supports its configured parallel capacity. The main view presents one card at a time.

Recent assignment metadata (up to 24 retained rows) adjusts candidate order. Topics, language, coarse message length, ratings and skips are bounded signals. The previous respondent, new participant opportunity and random exploration still matter. No generated questions, synthetic replies, semantic classification, or extra paid service. Drafts parked via View reply are held in tab memory and cleared on sign-out. Do not expect them to survive a reload. Follow-ups, awards and incoming replies use existing authorized state.

Run node tests/along.mjs and, after npm run build, python3 tests/along.py. The latter exercises two Chromium browsers with virtual passkeys, an incoming reply while composing, draft restoration, automatic return, skipping and opting out.
