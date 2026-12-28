# NE3XS current scope, historical requirements, and unresolved conflicts

Status: review candidate; no production release or change to economic rules authorized. The owner-directed [product baseline](PRODUCT_BASELINE-2026-12-27.md) is the source for fixed product scope. The [implementation and audit record](OPTIMIZATION-2026-12-28.md) is mutable engineering evidence, not product authority.

| Legacy requirement | Current owner-directed scope / existing implementation | Disposition |
|---|---|---|
| MASTER #01/#02/#16 DAG, user-configured context/rating view | New prompt is independent; new branching/context/rating requests rejected by `api.mjs` after existing idempotency receipt handling | Do not revive. Keep historical data and existing receipts; migration/deletion not authorized. |
| MASTER #04 and ROUTING §2 manual unicast/multicast/broadcast | Normal flow automatic adaptive; new non-adaptive prompt rejected. Legacy branches remain to handle stored questions. | Manual controls excluded from new product; do not delete legacy data paths without proof. |
| MASTER #21 AI provider evolution | Human network; automatically select humans, no fabricated AI or human answer source. | AI roadmap retired from current scope. |
| MASTER #10 identity example and labels | Per-prompt anonymity remains. Per-answer human badge not mandatory; service descriptions must remain accurate. | Preserve identity/access guarantees. |
| MASTER #19 and P2P_MEDIA_PROTOCOL full WebRTC suite | Text/images/audio only; file input accepts image/audio; stage validates JPEG and canonical WAV. Worker denies camera, microphone and display-capture permissions. | Other media and calls out of current scope; no WebRTC feature additions. |
| P2P as a goal vs. means (2026-12-28) | Owner clarified that P2P was chosen to reduce server load. Image/audio delivery and the ability to use the service are the requirements. | Resolved at product level. Compare delivery success and server cost including relay, failed attempts and fallback. Keep existing asynchronous delivery. Do not enable new signaling, require peer presence or infer a retention waiver. |
| AGENTS invariant 6, MASTER #11, P2P_MEDIA_PROTOCOL zero server-persistent media | Existing `post-media.mjs` + `0033_post_media.sql` use server-side R2 ciphertext and expiring DB keys; upload staging TTL 900 s; attached lifetime follows existing post logic. This is not P2P or proof of zero persistent storage. | **UNRESOLVED safety conflict; release blocker.** Keep existing authorized text/image/audio behavior in isolated candidate; no expanded retention or access. The permitted server-side storage boundary still needs explicit resolution after privacy review. See the [backend report](BACKEND-2026-12-28.md). Do not redefine ciphertext as no storage. |
| EMP_PROTOCOL rating-based mining and PostgreSQL schema | Current D1 `movements` ledger, `emp_balance` and receipt/extra rewards; rating endpoint retired. Current normal question price and reward rules are in code and existing tests. | Freeze implemented economics, prices and reward eligibility per owner. Do not reintroduce rating mint. Detailed owner-confirmed economy spec pending; retain ledger and nonnegative-balance invariants. |
| AGENTS PoC #5–#7 WebRTC/STUN/TURN | Live video/calls/general files excluded. Actual media transport differs; PoC flags historically required. | Do not mark gate PASS or waive safety. Review media architecture/acceptance gate with owner before release. |
| Post pause/resume | No dedicated post-pause endpoint in current API inventory. `pausedReply` is responder draft while returning to own question, `resumeConnection` is transport recovery, EMP pause is safety. | Retain draft, recovery, cancel/close, expiry, availability and safety. No deletion on name matching. |
| Optional tips, bounties, checkpoints, replica | Present or legacy-recovery paths; economy and history dependencies. | Not approved for blanket removal. |
| Capacity goals | 10k initial, 100k active long-term; account population, concurrency and active window are distinct. | Quality/time threshold, DAU/MAU, budget and peak distribution remain open. No claim of ready capacity from synthetic data. |

## Authority and verification

- Product scope above supersedes obsolete feature obligations only where explicitly directed by the owner. Legacy protocol documents remain historical references and sources of safety constraints.
- Runtime choice (SQL indexes, batching, cache, transport, fan-out algorithms, UI implementation) belongs to the implementation record; never change price, reward, permission, retention or user-visible obligations merely to improve a benchmark.
- The old static verifier checks legacy schema/spec structure and some mathematical vectors; it is not a full audit of the deployed D1/R2 runtime.
- Production multi-passkey, actual device, network/PoC, legal and trademark checks retain their original release status. No deployment or main merge until reviewed.
