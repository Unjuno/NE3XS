# NE3XS — EMP Resource Economy & Controlled Mining Protocol

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Governing Spec:** `docs/MASTER_SPEC.md` (Decisions #05, #06, #07, #08)  
**Nature of EMP:** Non-monetary internal utility point. **Not purchasable with money, not redeemable for money, not convertible to cryptocurrency, and not transferable outside NE3XS.**

---

## 1. Numeric Representation & Exact Double-Entry Ledger Model

### 1.1 Fixed-Point Integer Units (`micro-EMP`)
All server calculations, database columns, and API payloads represent EMP as **64-bit signed/unsigned integers in `micro-EMP`**:
$$1\ \text{EMP} = 1{,}000{,}000\ \text{micro-EMP}$$
- **Zero floating-point storage:** Never use `FLOAT`/`DOUBLE` for balances or ledger deltas.
- UI renders `micro_emp / 1_000_000` rounded to 2 decimal places (e.g., `12.50 EMP`), while preserving exact integer precision in the database.

### 1.2 Exact Zero-Sum Double-Entry Journal Specification
Every EMP balance change writes a balanced transaction group (`tx_id`) into the append-only `ledger_entries` table (physically guarded against `UPDATE`/`DELETE` by `trg_ledger_entries_immutable`) whose `delta_micro_emp` values sum to **strictly `0`**:

| `entry_type` | Debit Entry (`account_id`, `bucket`, `delta`) | Credit Entry (`account_id`, `bucket`, `delta`) | Net Sum |
|---|---|---|---|
| `starter_grant` | `('system:mint_pool', 'system', -G)` | `('user:<U>', 'available', +G)` | `0` |
| `controlled_mining` | `('system:mint_pool', 'system', -R)` | `('user:<Resp>', 'available', +R)` | `0` |
| `bounty_reserve` | `('user:<Asker>', 'available', -B)` | `('user:<Asker>', 'reserved', +B)` | `0` |
| `bounty_release` | `('user:<Asker>', 'reserved', -X)` | `('user:<Resp>', 'available', +X)` | `0` |
| `bounty_refund` | `('user:<Asker>', 'reserved', -Y)` | `('user:<Asker>', 'available', +Y)` | `0` |
| `direct_tip` | `('user:<Asker>', 'available', -T)` | `('user:<Resp>', 'available', +T)` | `0` |
| `sink_priority` / `sink_fanout` / `sink_context` / `sink_ttl` | `('user:<Asker>', 'available', -S)` | `('system:sink_burn', 'system', +S)` | `0` |

**Conservation Invariants:**
1. $\forall \text{tx\_id}: \sum_{e \in \text{tx\_id}} e.\text{delta\_micro\_emp} = 0$
2. $\forall u: \text{wallets}[u].\text{available\_micro\_emp} = \sum_{e \in (u,\text{available})} e.\text{delta\_micro\_emp} \ge 0$
3. $\forall u: \text{wallets}[u].\text{reserved\_micro\_emp} = \sum_{e \in (u,\text{reserved})} e.\text{delta\_micro\_emp} = \sum_{\text{escrows}(u)} (\text{total} - \text{released} - \text{refunded}) \ge 0$

---

## 2. Controlled Mining Specification

### 2.1 Eligibility, Immutability & Single-Mint Rule
Controlled Mining mints new EMP **exclusively** when an asker submits a high rating (`rating >= 4` on a `1–5` integer scale) on an active human responder's response:
1. **Immutable Rating:** Once a response is rated (`responses.rating IS NOT NULL`), subsequent rating calls return `409 ALREADY_RATED`.
2. **Self-Rating Impossible:** Asker and responder are always distinct accounts (`prompt.asker_id != response.responder_id`).
3. **Strictly Once Per Response:** Enforced by `UNIQUE (response_id)` and `trg_mining_awards_immutable` on `mining_awards`.
4. **Human & Active Responder Gate:** If `response.provider_type = 'ai'` → record `responses.rating` without inserting into `mining_awards` (since `responder_id` is `NULL`) and return `awarded_micro_emp = 0` (`NON_HUMAN_PROVIDER`). If a human responder account is `suspended` or `deleted` → insert `mining_awards` with `awarded_micro_emp = 0` and `cap_reason = 'RESPONDER_INACTIVE'`.
5. **Minimum Substance Gate:** Response must contain at least `12` non-whitespace Unicode code points (excluding pure punctuation/whitespace spam) to qualify for mining.
6. **Consecutive Burst Cap:** If the same responder sends multiple consecutive responses to the same prompt, **at most 2 responses per `(prompt_id, responder_id)`** may trigger Controlled Mining (and total mined across that `(prompt_id, responder_id)` pair is still capped at `50 EMP`).

### 2.2 Deterministic Mixed-Language Token Count & Hybrid Reward Formula
Trim leading/trailing whitespace and collapse internal whitespace runs to single spaces. Partition non-whitespace Unicode code points into:
- $N_{\text{cjk}}$: Hiragana (`U+3040–309F`), Katakana (`U+30A0–30FF`), CJK Unified Ideographs (`U+4E00–9FFF`), Hangul (`U+AC00–D7AF`), CJK/Fullwidth punctuation (`U+3000–303F`, `U+FF00–FFEF`).
- $N_{\text{other}}$: All other non-whitespace Unicode code points.

Compute normalized token count $T$ deterministically:
$$T = \text{clamp}\left(\left\lceil \frac{N_{\text{cjk}}}{1.5} + \frac{N_{\text{other}}}{4.0} \right\rceil,\ 1,\ 4000\right)$$

**Token-Count Unit-Test Vectors:**
- `"Hello world! This is a test."` → `T = 6`
- `"こんにちは、世界！テストです。"` → `T = 10`
- `"NE3XSのAdaptive Parallel Routerを設計する。"` → `T = 12`

For rating $Q \in \{4, 5\}$ and current supply-demand multiplier $D \in [0.5, 2.0]$:
$$R_{\text{raw}} = \left( B + \alpha \cdot \ln\left(1 + \frac{T}{\tau}\right) \right) \cdot \left(\frac{Q}{5}\right) \cdot D$$
$$R_{\text{final}} = \min\Big(\lfloor R_{\text{raw}} \rfloor,\ R_{\max},\ C_{\text{user\_rem}},\ C_{\text{global\_rem}}\Big)$$

**Default Calibrated Constants (Configurable in `system_config`):**
- Base reward $B = 5{,}000{,}000$ micro-EMP (`5.00 EMP`)
- Diminishing length scale $\alpha = 8{,}000{,}000$ micro-EMP (`8.00 EMP`), inflection $\tau = 120$ tokens
- Per-response hard ceiling $R_{\max} = 50{,}000{,}000$ micro-EMP (`50.00 EMP`)
- Per-responder 24-hour rolling cap $C_{\text{user}} = 200{,}000{,}000$ micro-EMP (`200.00 EMP`)
- Global 24-hour rolling emission cap $C_{\text{global}} = 50{,}000{,}000{,}000$ micro-EMP (`50,000.00 EMP`)

### 2.3 Deterministic Unit-Test Vectors (Uncapped $C_{\text{user\_rem}}, C_{\text{global\_rem}}$)

Implementation tests MUST match these exact integer `micro-EMP` outputs:

| Case | $T$ (tokens) | $Q$ | $D$ | Expected `awarded_micro_emp` | Display (EMP) |
|---|---|---|---|---:|---:|
| Short response, 4 stars | `60` | `4` | `1.0` | `6594976` | `6.59 EMP` |
| Medium response, 5 stars | `240` | `5` | `1.0` | `13788898` | `13.79 EMP` |
| Long response, 5 stars, high demand | `1000` | `5` | `1.5` | `34303106` | `34.30 EMP` |
| Max-clamped response, 5 stars, peak demand | `4000` | `5` | `2.0` | `50000000` *(hard cap)* | `50.00 EMP` |
| Low-demand cooling, 4 stars | `120` | `4` | `0.5` | `4218070` | `4.22 EMP` |

### 2.4 Supply-Demand Adjustment Factor $D$
Recomputed every 15 minutes (and persisted in `system_config`) from rolling 1-hour ratio of open prompts to active responder slots $\rho = \frac{\text{open\_prompts\_1h}}{\max(1,\ \text{active\_responder\_slots\_1h})}$:
$$D = \text{clamp}\left(0.5 + 0.5 \cdot \rho,\ 0.5,\ 2.0\right)$$

---

## 3. Voluntary User-to-User Transfers (Bounties & Tips)

Because voluntary bounties are **asker-released** and Controlled Mining is **asker-rated** (no locked counterparty billing contracts), the legacy v1.0 `disputes` arbitration table is superseded by automatic expiry refunds and post-report moderation (`reports`).

### 3.1 Prompt Bounties (Escrow Flow)
1. **Reserve on Prompt Creation:** Asker attaches `bounty_micro_emp` (min `1 EMP`, max `500 EMP`). Server atomically writes `bounty_reserve` (`available -> reserved`) and creates a `bounty_escrows` row.
2. **Release to Responder(s):** Asker awards all or part of the escrowed bounty (`POST /api/emp/bounties/:promptId/release`). Server atomically writes `bounty_release` (`asker:reserved -> responder:available`).
3. **Automatic Expiry / Delete / Suspension Refund:** When the prompt expires, closes, or the asker deletes or is suspended from their account, any unreleased escrow is **automatically refunded** (`asker:reserved -> asker:available`), setting `bounty_escrows.status = 'refunded'` once `released_micro_emp + refunded_micro_emp = total_micro_emp` (enforced by SQL `CHECK`). While `FF_EMP_MUTATIONS_PAUSED=true`, EMP-mutating endpoints return `503 EMP_MUTATIONS_PAUSED` without affecting free text chat.

### 3.2 Direct Post-Response Tip
An asker may send a direct voluntary tip (`1 EMP` to `200 EMP`) to any active human responder who answered their prompt (`POST /api/emp/tips`), transferring atomically from `user:<asker>` to `user:<responder>` with zero platform fee.

---

## 4. EMP Utility Sinks (Deflationary Balance)

| Utility Action | Default Cost (EMP) | Effect |
|---|---|---|
| **Priority Routing Tier 1** | `2.00 EMP` | `+12` queue priority score (~2 min head start) |
| **Priority Routing Tier 2** | `5.00 EMP` | `+30` queue priority score (~5 min head start) |
| **Multicast Fan-Out Expansion** | `1.00 EMP` per extra responder above 3 (up to 10) | Increases parallel responder count |
| **Broadcast Mode** | `10.00 EMP` (base 15) / `20.00 EMP` (up to 30) | High-fan-out crowd prompt |
| **Context Window Expansion** | `3.00 EMP` | Expands context cap from `32 msgs / 32 KB` to `64 msgs / 64 KB` for that prompt |
| **Prompt TTL Extension** | `2.00 EMP` per `+24 hours` (up to `168 hours` total) | Keeps prompt active on server longer |

---

## 5. Anti-Sybil, Anti-Collusion & Anti-Farming Invariants

Because NE3XS intentionally avoids AI content surveillance and collects no email/phone numbers, EMP abuse is prevented structurally:
1. **Starter Grant Sybil Shield:** New Passkey accounts receive `20.00 EMP` up to **2 starter grants per `/24` IPv4 (or `/48` IPv6) subnet per 24 hours** (tracked via `HMAC-SHA256(SUBNET_HASH_SALT, subnet)` in `rate_limit_buckets`). Signups beyond this subnet cap still succeed cleanly with `0 EMP` starter grant.
2. **Anti-Sybil Transfer Gate:**
   - Utility sinks (`priority`, `fanout`, `context`, `ttl`) are usable immediately with starter EMP.
   - Peer-to-peer EMP outflows (`bounty_reserve`, `direct_tip`) require **either** `account_age >= 24 hours` **or** `>= 1` earned Controlled Mining award, and accounts `< 7 days` old are capped at `50 EMP / 24h` in total peer outflows to any single recipient.
3. **Pairwise Mining Diminishing Cap:** Between any ordered pair `(asker_id, responder_id)`, at most **3 Controlled Mining awards per 24 hours** are permitted.
4. **Reciprocal Ping-Pong Guard:** If account $A$ and account $B$ mutually mine each other in the same 24-hour window more than twice, subsequent ratings still record UI stars, but `mining_award = 0` with `cap_reason = 'PAIRWISE_CAP_REACHED'`.
5. **New-Account Mining Velocity Cap:** Accounts `< 1 hour` old are capped at `25 EMP` in Controlled Mining emissions during their first 24 hours.
6. **Idempotency & Lock Ordering:** Every EMP-mutating endpoint requires an `Idempotency-Key` (UUIDv4, concurrent-safe lock + `request_hash` check). Multi-wallet transactions MUST lock rows in ascending `user_id` order (`ORDER BY user_id ASC FOR UPDATE`) to guarantee deadlock freedom.
