# NE3XS — EMP Resource Economy & Controlled Mining Protocol

**Governing Spec:** `docs/MASTER_SPEC.md` (Decisions #05, #06, #07, #08)  
**Nature of EMP:** Non-monetary internal utility point. **Not purchasable with money, not redeemable for money, not convertible to cryptocurrency, and not transferable outside NE3XS.**

---

## 1. Numeric Representation & Double-Entry Ledger Model

### 1.1 Fixed-Point Integer Units (`micro-EMP`)
All server calculations, database columns, and API payloads represent EMP as **64-bit signed/unsigned integers in `micro-EMP`**:
$$1\ \text{EMP} = 1{,}000{,}000\ \text{micro-EMP}$$
- **Zero floating-point storage:** Never use `FLOAT`/`DOUBLE` for balances or ledger deltas.
- UI renders `micro_emp / 1_000_000` rounded to 2 decimal places (e.g., `12.50 EMP`), while preserving exact integer precision in the database.

### 1.2 System Accounts & Double-Entry Conservation
Every EMP balance change writes a balanced transaction group (`tx_id`) into the append-only `ledger_entries` table whose `delta_micro_emp` values sum to **strictly `0`**:

| System Account (`account_type`) | Purpose |
|---|---|
| `system:mint_pool` | Counter-entry for initial signup grants and Controlled Mining emissions (negative balance tracks cumulative emitted supply). |
| `system:sink_burn` | Counter-entry for utility sinks (priority routing, fan-out expansion, context expansion, TTL extension) — permanently burns EMP to offset emission. |
| `system:escrow` | Temporary holding account for active voluntary prompt bounties until released to responder(s) or refunded to asker on expiry/cancellation. |
| `user:<user_id>` | Individual user wallet (`wallets.available_micro_emp`, `wallets.reserved_micro_emp`). |

**Conservation Invariant:**
$$\sum_{e \in \text{ledger\_entries}} e.\text{delta\_micro\_emp} = 0$$
$$\forall u: \text{wallets}[u].\text{available\_micro\_emp} = \sum_{e \in \text{ledger\_entries}(u, \text{available})} e.\text{delta\_micro\_emp} \ge 0$$

---

## 2. Controlled Mining Specification

### 2.1 Eligibility & Single-Mint Rule
Controlled Mining mints new EMP **exclusively** when an asker submits a high rating (`rating >= 4` on a `1–5` integer scale) on a human responder's response:
1. **Self-Rating Impossible:** Asker and responder are always distinct accounts (`prompt.asker_id != response.responder_id`).
2. **Strictly Once Per Response:** Enforced by `UNIQUE (response_id)` on `mining_awards`. Updating a rating later does **not** re-mint or claw back minted EMP.
3. **Minimum Substance Gate:** Response must contain at least `12` non-whitespace Unicode code points (excluding pure punctuation/whitespace spam) to qualify for mining.
4. **Consecutive Burst Cap:** If the same responder sends multiple consecutive responses to the same prompt, **at most 2 responses per `(prompt_id, responder_id)`** may trigger Controlled Mining (and total mined across that `(prompt_id, responder_id)` pair is still capped at `50 EMP`).

### 2.2 Hybrid Reward Formula
For an eligible response with rating $Q \in \{4, 5\}$, normalized token count $T$ (computed deterministically on the server as `ceil(utf8_char_count / 4)` for Latin-dominant text or `ceil(cjk_char_count / 1.5)` for CJK text, clamped to $T \in [1, 4000]$), and current network supply-demand multiplier $D \in [0.5, 2.0]$:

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
- When prompts outnumber responders ($\rho > 1$), $D$ rises toward `2.0`, incentivizing more users to switch to **Answer Mode**.
- When responders outnumber prompts ($\rho < 1$), $D$ cools toward `0.5`, preventing excess inflation.

---

## 3. Voluntary User-to-User Transfers (Bounties & Tips)

In addition to Controlled Mining, askers may voluntarily spend their own EMP to reward responders. Because voluntary bounties are **asker-released** and Controlled Mining is **asker-rated** (no locked counterparty billing contracts), the legacy v1.0 `disputes` arbitration table is superseded by automatic expiry refunds and post-report moderation (`reports`).

### 3.1 Prompt Bounties (Escrow Flow)
1. **Reserve on Prompt Creation:** Asker attaches `bounty_micro_emp` (min `1 EMP`, max `500 EMP`). Server atomically moves `bounty_micro_emp` from `user:<asker>` (`available` → `reserved`) and credits `system:escrow`.
2. **Release to Responder(s):** Asker explicitly awards all or part of the escrowed bounty to one or more responders on that prompt (`POST /api/emp/bounties/:promptId/release`). Server atomically transfers from `system:escrow` to `user:<responder>` and reduces asker's `reserved_micro_emp`.
3. **Automatic Expiry Refund:** When the prompt reaches `expires_at` (or asker closes/cancels), any unreleased escrow is **automatically refunded** back to `user:<asker>` by the GC/expiry transaction.

### 3.2 Direct Post-Response Tip
An asker may send a direct voluntary tip (`1 EMP` to `200 EMP`) to any responder who answered their prompt (`POST /api/emp/tips`), transferring atomically from `user:<asker>` to `user:<responder>` with zero platform fee.

---

## 4. EMP Utility Sinks (Deflationary Balance)

Utility sinks burn EMP into `system:sink_burn` to give EMP real in-platform utility while controlling long-term supply:

| Utility Action | Default Cost (EMP) | Effect |
|---|---|---|
| **Priority Routing Tier 1** | `2.00 EMP` | `+12` queue priority score (~2 min head start) |
| **Priority Routing Tier 2** | `5.00 EMP` | `+30` queue priority score (~5 min head start) |
| **Multicast Fan-Out Expansion** | `1.00 EMP` per extra responder above 3 (up to 10) | Increases parallel responder count |
| **Broadcast Mode** | `10.00 EMP` (base 15) / `20.00 EMP` (up to 30) | High-fan-out crowd prompt |
| **Context Window Expansion** | `3.00 EMP` | Expands context cap from `32 msgs / 32 KB` to `64 msgs / 64 KB` for that prompt |
| **Prompt TTL Extension** | `2.00 EMP` per `+24 hours` (up to `168 hours` total) | Keeps prompt active on server longer |

*Starter Grant:* Newly registered Passkey accounts receive a one-time `20.00 EMP` starter grant (subject to Sybil rate limiting by IP/subnet & device attestation heuristics) so new users can immediately test utility features.

---

## 5. Anti-Collusion & Anti-Farming Invariants

Because NE3XS intentionally avoids AI content surveillance, EMP abuse is prevented structurally via **graph & rate controls**:
1. **Pairwise Mining Diminishing Cap:** Between any ordered pair `(asker_id, responder_id)`, at most **3 Controlled Mining awards per 24 hours** are permitted (prevents two colluding accounts from repeatedly rating each other).
2. **Reciprocal Ping-Pong Guard:** If account $A$ and account $B$ mutually mine each other in the same 24-hour window more than twice, subsequent ratings still record UI stars, but `mining_award = 0` with reason `PAIRWISE_CAP_REACHED`.
3. **Account Age / Activity Velocity:** Brand-new accounts (`< 1 hour` old) have a reduced mining emission cap (`25 EMP` in first 24h) until normal activity is observed.
4. **Idempotency Enforcement:** Every state-changing EMP endpoint requires an `Idempotency-Key` header (UUIDv4), persisted in `idempotency_keys` for 24 hours. Duplicate requests return the original response without re-executing ledger writes.
5. **Transaction Lock Ordering:** Whenever two user wallets are locked in a single SQL transaction (e.g., direct tip), always lock rows in ascending `user_id` order (`ORDER BY user_id ASC FOR UPDATE`) to eliminate deadlocks.
