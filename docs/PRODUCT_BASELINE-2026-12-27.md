# NE3XS — Product baseline and optimization mandate (2026-12-27)

Status: owner-directed product decisions recorded from the 2026-12-27 discussion. This document is a product-level change record, not proof of implementation or release readiness. Reconcile conflicting legacy requirements explicitly before changing runtime behavior. Preserve existing safety, privacy, legal, ledger and operational gates.

## Fixed product direction
- Primary objective: minimize time from submission to a meaningful response from the human network, with the ease and perceived immediacy of a familiar generative-AI chat interface. Questions, casual remarks, conversations and emotional sharing are all valid inputs.
- Automatically select and assign responders; no manual responder search or routing configuration should be required in the normal flow. No AI responder generation is authorized by this decision. Per-answer human labels are not required; do not misrepresent the source of responses in service descriptions or UI.
- Supported communication media: text, images and audio only. Remove document/general file, video and screen-sharing functionality from the target product, preserving shared image/audio paths and safe access to existing data as appropriate. Do not add live calls or other media features as part of this work.
- Familiar chat interaction, minimal onboarding and minimal economic UI. Show accurate cost before commitment and make balances/history accessible; do not require unnecessary economic operations. No artificial delay of already received replies.
- EMP is a non-monetary resource allocation and congestion-control mechanism: routing priority, scarce responder capacity and server load management are primary roles; encouraging useful answers and sustainable circulation are also essential. Preserve current pricing, rewards, ledger invariants and anti-abuse rules as the baseline. Changes to economic rules require separate explicit approval. No debt/negative balances, fiat or paid autoscaling. Hard capacity and safety controls remain independent of EMP.
- Remove unnecessary manual pause/resume of submitted posts where dependency analysis confirms safe removal; retain cancellation, expiration, safety stops and responder availability controls. Games remain out of scope. Do not assume optional EMP replication, tips or other economy features are approved for removal; evaluate separately.
- Initial capacity objective: 10,000 simultaneous connections. Owner clarification on 2026-12-28 sets a target of 100,000 concurrent active connections. Distinguish connected and authenticated users, recent activity, sustained frame rate, simultaneous posts and active responders. Traffic mix, duration, useful-answer criteria and budget remain open. Account count alone cannot establish capacity.

## Owner clarification (2026-12-28) — media delivery

People must be able to exchange supported images and audio with their text, including retrieving a committed attachment while its sender is offline. Logout and disconnection must not prevent delivery. Account deletion, blocks, loss of access and expiry still apply. P2P is one possible way to lower server load. Compare authorized delivery success, delays, retries and cost including relays.

The owner approves the existing time-limited encrypted storage scope only. Encrypted image and audio objects may be staged for 900 seconds. Once attached they are accessible until the earlier of post expiry and 24 hours after attachment. Keep current per-user limits, recipient restrictions, revocation and cleanup on expiry. This exception does not authorize plaintext persistence, retention extensions, new formats, public links or any release. Expiry denies access immediately. Physical deletion is asynchronous and must be retried on failure. See [reconciliation](SPEC_RECONCILIATION-2026-12-28.md).

## Separate specification from implementation
Product requirements describe observable behavior and invariants, not mandatory algorithms, SQL indexes, transport, cache sizes, fan-out or UI internals. Keep implementation design and optimization plan separate. Do not silently change product behavior to improve benchmarks. Existing protocol and safety requirements remain binding until explicitly reconciled. Record conflicts with MASTER_SPEC.md and domain specs (notably legacy media suite, manual routing, AI roadmap, DAG/rating requirements and human-label presentation); do not silently revive obsolete features or treat this record as permission to weaken safeguards.

## Optimization work order (mutable plan, not product specification)
1. Pin repository and production baselines; inventory feature dependencies and reconcile legacy specs. Record differences between Sites and GitHub.
2. Establish repeatable baseline tests: end-to-end first meaningful response, delivery latency, unanswered rate, response quality, DB reads/writes, requests, bytes, CPU/memory and costs. Distinguish automated responders from humans; record environment, repetitions, distribution and uncertainty.
3. Remove approved non-core features in isolated changes; preserve image/audio, data integrity, cancellation and moderation. Eliminate artificial presentation delay without changing reward eligibility.
4. Optimize routing, DB, synchronization, media and EMP processing jointly. Preserve rare-language eligibility, fairness, privacy, idempotency and economic invariants. Avoid local optimizations that degrade end-to-end outcomes.
5. Simplify design tokens/components and responder interaction. Keep the normal flow familiar and fast.
6. Test 10k/100k account populations separately from concurrency and actual active-user workloads. Check the application budget circuit breaker (prior report estimates ~425k measured monthly requests under its stated assumptions), pending limits, real multi-passkey E2E and actual devices. Never bypass limits merely to pass a benchmark.
7. Compare each change against pinned baseline; document rollback, regression results and remaining uncertainty. Release only under existing release gates and authorization.

## Acceptance and unresolved decisions
Primary metric: fraction of submissions receiving a meaningful human response within a specified time, including unanswered submissions in denominator. Measure time to first response separately from delivery, human thinking time and receipt. Quality definition, time threshold, percentile targets, active-user window, concurrency/load mix, operational budget and statistical sample size remain open. Prior suggested targets (60s/90%, median 5–15s, delivery 1s) are provisional, not binding. No claim of production-scale readiness based on synthetic tests. See docs/ROUTING-2026-12-27.md for prior evidence and limitations.

## Change control
Keep product decisions, acceptance criteria, implementation design, optimization backlog and benchmark evidence distinct. Product changes require explicit owner approval; implementation improvements within the agreed behavior may be proposed and tested independently. Do not mix unrelated changes. This record authorizes documentation of decisions, not deployment, new spending, or changes to economic rules. 
