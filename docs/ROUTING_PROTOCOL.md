# NE3XS — Adaptive Parallel Routing & Human-MoE Protocol

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Governing Spec:** `docs/MASTER_SPEC.md` (Decisions #01, #03, #04, #12, #13, #14, #15, #20, #23)  
**Primary Objective:** Minimize unanswered prompt rates and time-to-first-response (TTFR) without overloading human responders or incurring paid auto-scaling costs.

---

## 1. Mathematical Foundation: Hedged Parallel Fan-Out

Human responders are asynchronous and may skip or miss prompts. If a single responder has an independent probability $p \in (0, 1)$ of responding within window $T_w$, routing to $n$ responders in parallel yields a probability of receiving at least one response of:

$$P(\text{at least 1 response}) = 1 - (1 - p)^n$$

For example, if $p = 0.35$:
- $n = 1 \implies P = 35.0\%$
- $n = 3 \implies P = 72.5\%$
- $n = 5 \implies P = 88.4\%$

To balance **high answer probability** against **responder inbox noise**, NE3XS uses **Adaptive Parallel Routing** (hedged waves with early-stop upon first response).

---

## 2. Routing Modes (User-Selectable)

| Mode | Initial Wave ($n_0$) | Dynamic Expansion | Early-Stop on 1st Response | EMP Cost | Use Case |
|---|---|---|---|---|---|
| **`adaptive`** *(Default)* | $n_0 = 3$ | Yes: adds wave $n_1 = 3$ at $t = 45\text{s}$, wave $n_2 = 4$ at $t = 120\text{s}$ (max total $N_{\max} = 10$) | **Yes** (stops spawning new waves once $\ge 1$ response arrives; already-assigned responders may still answer) | Free (base) | Best balance of speed and low noise. |
| **`unicast`** | $n_0 = 1$ | Only if responder explicitly clicks `Skip` or times out after $90\text{s}$ (max 3 retries) | Yes | Free | Focused 1-responder question. |
| **`multicast`** | User selects $k \in [2, 5]$ (expandable to `10` via EMP) | Optional replacement on `Skip` | No (collects up to $k$ responders) | Free up to $k=3$; EMP sink for $k > 3$ | Comparing multiple human perspectives. |
| **`broadcast`** | Up to $N_{\text{bcast}} = 15$ (expandable to `30` via EMP, strictly capped by active pool health) | No | No | EMP sink required (prevents spam) | Crowd brainstorming / rapid consensus. |

*Invariant:* No prompt may ever be dispatched to more than `min(N_max, ceil(0.25 * active_responders))` responders in a single wave when `active_responders >= 20`, preventing a single prompt from flooding the entire network.

---

## 3. Candidate Eligibility, Presence Heartbeat & Hard Filters

Before scoring candidates for prompt $P$ (created by asker $A$), filter the pool of users in `mode = 'answer'` using these **hard constraints** (preventing ghost-offline dispatches):
1. **Active Presence Heartbeat:** `candidate.last_seen_at >= NOW() - INTERVAL '45 seconds'` (updated at most once per 15s on `GET /api/sync/events`, `GET /api/queue/incoming`, or active WS/SSE ping; indexed via `idx_users_answer_online`).
2. **Self-Exclusion:** `candidate.user_id != A`.
3. **Block Isolation (Bidirectional):** Neither $A$ has blocked `candidate` nor `candidate` has blocked $A$.
4. **No Duplicate Assignment:** `candidate` is not already assigned to prompt $P$ in an earlier wave.
5. **Concurrency Cap:** `candidate.active_assignments < candidate.max_concurrent_prompts` (user-configurable between `1` and `10`, default `3`).
6. **Account Standing:** `candidate.status = 'active'` and not under temporary spam/rate cooldown.
7. **Language Match (Strict or Fallback):**
   - Wave 0 strictly requires `P.target_language IN candidate.languages` (when `P.target_language != 'any'`).
   - If zero candidates match in Wave 0, the router places the prompt in `queued`, notifies the asker (`no_exact_language_responders`), and allows either waiting in queue or broadening to `'any'`.

---

## 4. Human-MoE Candidate Scoring Function

Each eligible candidate $u$ is scored for prompt $P$ using a bounded composite score $S(u, P) \in [0, 1]$:

$$S(u, P) = 0.35 \cdot S_{\text{tag}}(u, P) + 0.25 \cdot S_{\text{rep}}(u, P) + 0.20 \cdot S_{\text{resp}}(u) + 0.10 \cdot S_{\text{load}}(u) + 0.10 \cdot \epsilon_u$$

Where:
1. **Tag Relevance $S_{\text{tag}}(u, P) \in [0, 1]$:**
   - Jaccard similarity between `P.expertise_tags` and `u.expertise_tags`.
   - If `P.expertise_tags` is empty, $S_{\text{tag}} = 0.5$ for all candidates.
   - *UI / Legal Guardrail:* Expertise tags are strictly self-declared; UI MUST never render them as certified medical, legal, or financial credentials.
2. **Tag-Specific Reputation $S_{\text{rep}}(u, P) \in [0, 1]$:**
   - Bayesian-smoothed average rating across matching tags (or global responder rating if no tags):
     $$S_{\text{rep}} = \frac{\sum r_i + m \cdot \mu_0}{c + m} \div 5.0$$
     with prior mean $\mu_0 = 3.5$ and prior weight $m = 5$ (prevents cold-start starvation and single-rating spikes).
3. **Responsiveness $S_{\text{resp}}(u) \in [0, 1]$:**
   - Exponentially weighted moving average (EWMA) of recent completion rate and speed (normalized so responding within `120s` scores near `1.0`). Skipping promptly (`Skip`) is penalized far less than silently ignoring until timeout.
4. **Load Headroom $S_{\text{load}}(u) \in [0, 1]$:**
   - $S_{\text{load}}(u) = 1 - \frac{\text{active\_assignments}(u)}{\text{max\_concurrent\_prompts}(u)}$.
5. **Controlled Randomness $\epsilon_u \sim \text{Uniform}(0, 1)$:**
   - Prevents deterministic lock-in to the same top responders.

### Exploration Slot Guarantee (Anti-Starvation)
In any wave of size $n \ge 3$, **at least 1 slot** (up to 25% of the wave) is reserved as an **Exploration Slot**, selecting uniformly at random from eligible candidates with fewer than `10` lifetime rated responses (if any exist). This guarantees new responders receive traffic and build reputation.

---

## 5. Dynamic Load Control, Waiting Queues & EMP Priority

Because NE3XS runs with **zero paid auto-scaling**, overload is handled deterministically via priority queuing:

### 5.1 Prompt Queue Priority Score
When active responder capacity is saturated (`available_slots < pending_prompts`), pending prompts enter the **Routing Waiting Queue** ordered by:

$$\text{Priority}(P) = \text{base\_age\_score}(P) + \text{emp\_boost\_score}(P)$$

- `base_age_score(P)`: Increases linearly with wait time (`+1.0` per `10 seconds` waited) so free prompts **never starve** behind EMP-boosted prompts.
- `emp_boost_score(P)`:
  - Standard (0 EMP): `+0`
  - Priority Tier 1 (`2 EMP` sink): `+12` (equivalent to ~2 minutes head start)
  - Priority Tier 2 (`5 EMP` sink): `+30` (equivalent to ~5 minutes head start)

### 5.2 Backpressure, Burst Limits & Shedding
- **Per-User Prompt Rate Limit:** Default `5 prompts / 10 minutes` and max `5 concurrent active prompts` per asker (enforced via `rate_limit_buckets`; tightened dynamically if global queue depth `> 500`).
- **Consecutive Response Burst Limit:** A responder may send up to **10 consecutive responses** (`sequence_no 1..10`) per prompt with a minimum `5-second` cooldown between replies (prevents single-prompt spam floods).
- **Queue Cap:** If waiting queue exceeds `2,000` prompts, new non-priority prompts receive `429 QUEUE_SATURATED` with a `Retry-After` header rather than crashing the database.

---

## 6. Assignment State Machine

Each `(prompt_id, responder_id)` pair in `prompt_assignments` follows this strict state machine:

```text
  [dispatched] ──(responder views)──> [viewed]
       │                                 │
       ├──(responder skips)──────────> [skipped]      (frees slot immediately)
       ├──(responder replies >=1)────> [answered]     (responder may send up to 10 replies until prompt expires)
       ├──(no reply within 180s)─────> [timed_out]    (frees slot; triggers adaptive wave if needed)
       └──(prompt expires/closed)────> [expired]
```

### Early-Stop Semantics
- In `adaptive` mode, as soon as **any** assigned responder submits a valid response (`responses` insert), the prompt's `expansion_stopped` flag becomes `true`.
- No further waves are dispatched, **but** responders already in `[dispatched]` or `[viewed]` from earlier waves are NOT abruptly kicked—they may still submit their in-progress answers (supporting One-to-Many richness).

---

## 7. Future AI & Hybrid Routing Hook (Phase 2+)

When `FF_AI_INFERENCE_PROVIDERS=true`:
- `inference_mode = 'human'`: Executes sections 2–6 exclusively.
- `inference_mode = 'ai'`: Bypasses human candidate pool and dispatches to registered `AIProvider`.
- `inference_mode = 'hybrid'`: Dispatches concurrently to `HumanMoEProvider` and `AIProvider` under the same `prompt_id`, tagging responses clearly as `Human #<ALIAS>` vs `AI (<model>)`.
- `inference_mode = 'auto'`: Routes to human first when online pool matches language/tags with estimated TTFR `< 60s`, or blends lightweight AI when human pool is saturated.
