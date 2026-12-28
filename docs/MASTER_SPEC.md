# NE3XS — Master Build Specification (v2.0)

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Status:** Authoritative Engineering Specification (Supersedes EMP Chat v1.0 Draft)  
**Project Name:** NE3XS (*Connect Intelligence.*)  
**Repository:** `Unjuno/NE3XS` (Public)  
**Production Domain:** `https://ne3xs.com` (Porkbun)  
**Primary Runtime Target:** ChatGPT Sites (10 GB persistent storage budget, free-tier operation)  
**Implementation & Maintenance Agent:** Dots  

---

## 1. Executive Summary & Product Vision

**NE3XS** is a **Heterogeneous Intelligence Network** presented through a familiar generative-AI chat interface. Instead of routing every prompt exclusively to an LLM, NE3XS initially performs inference via **human responders** and is architecturally designed to progressively integrate AI models across five evolutionary phases (`Human` → `Human + Lightweight AI` → `Human + Frontier AI` → `Hybrid` → `Autonomous Hybrid`).

Unlike legacy 1-to-1 random chat applications, NE3XS treats **each prompt** as an independently routable inference request:
- **Asynchronous & Non-Blocking:** Askers submit a prompt and do not need to wait synchronously in a locked room. Responders answer whenever they are ready.
- **One-to-Many & Multi-Turn Burst:** Multiple human responders may answer the same prompt, and the same responder may send multiple consecutive responses to refine or expand their answer.
- **Branchable Conversation DAG & Variable Context Window:** Askers organize received answers in a branching conversation graph (DAG) and explicitly choose which prior messages (up to a configurable window, default max 32) are attached as context to the next prompt.
- **EMP Resource Economy (Non-Monetary):** A completely free platform with zero fiat payments, zero cryptocurrency, zero advertisements, and zero paid auto-scaling. Network resources and responder motivation are coordinated via **EMP**, an internal non-convertible utility point minted through **Controlled Mining** when askers award high ratings.

---

## 2. Authoritative Decision Ledger (All 24 Architectural Decisions)

This table reconciles all 24 product/architecture decisions with the initial v1.0 baseline. Where the initial v1.0 draft assumed 1-to-1 sessions, this ledger is authoritative.

| # | Domain | Final Binding Decision |
|---|---|---|
| 01 | Responder Connection Unit | **Prompt-unit routing** (conversation history persists as a DAG, while responders are newly selected per prompt). |
| 02 | Context Sharing Scope | **Variable Context Window** (asker adjusts shared parent messages, default cap 32 messages & character budget; historical P2P media is never auto-forwarded). |
| 03 | Response Generation Timing | **Asynchronous responses** (routed per prompt; responders answer on their own schedule without forcing asker synchronous wait). |
| 04 | Response Multiplicity & Routing Scope | **One-to-Many** (multiple responders + multiple consecutive messages per responder allowed) + **User-specified routing** (`unicast`, `multicast`, `broadcast`, `adaptive`). |
| 05 | EMP Issuance & Circulation | **Controlled Mining** (minted strictly within caps on valid positive evaluation; voluntary user-to-user EMP transfers/bounties permitted; never purchasable/redeemable for money). |
| 06 | Mining Validity Criterion | **Asker high-rating trigger** (strictly at most one mint event per `response_id`, respecting per-response, per-user-daily, and global-daily ceilings). |
| 07 | Reward Calculation | **Hybrid formula**: base reward + diminishing token-volume bonus, scaled by rating factor $Q/5$ and supply-demand factor $D$, hard-capped at `50 EMP` per response. |
| 08 | EMP Utility Sinks | **Intellectual resource access expansion**: voluntary responder bounties/tips, routing priority boost, fan-out responder count expansion, context window expansion, and prompt TTL extension. |
| 09 | Authentication & Identity | **Passkey authentication (WebAuthn / FIDO2)** — no email, password, or real name required; `Secure; HttpOnly; SameSite=Lax` session cookies. |
| 10 | Public User Identity | **Per-prompt ephemeral anonymous ID** (e.g., `Human #8F2A` in prompt A, `Human #C91E` in prompt B) backed by a private persistent internal `user_id`. |
| 11 | Data Retention & Storage | Local-first TTL-based server retention and long-term client persistence (IndexedDB, OPFS). Owner amendment 2026-12-28. Retain the existing encrypted, expiring image/audio path under [current limits](PRODUCT_BASELINE-2026-12-27.md) for offline delivery. Other retention and moderation constraints remain binding. |
| 12 | Prompt Lifecycle | **Default 24-hour TTL** + optional EMP-funded TTL extension (up to 168h max). |
| 13 | Dynamic Routing Strategy | **Adaptive Parallel Router** (initial hedged parallel fan-out + dynamic wave expansion until first response arrives, then early-stop expansion to minimize unanswered rate and latency). |
| 14 | Responder Load Management | **Responder-configured concurrency cap + dynamic server load control** (skip freely without harsh penalty; fairness exploration slots for new responders). |
| 15 | Expertise & Routing | **Human-MoE Router**: self-declared expertise tags (explicitly labeled as self-declared, never licensed credentials) + per-tag reputation + exploration. |
| 16 | Multi-Response UI & Selection | **View switcher** (chronological / rating / by-responder) + **DAG branch selection** to pick which response(s) enter the next prompt's context. |
| 17 | Moderation Model | **Post-report moderation only** (no AI content surveillance, no banned-word filters, no proactive admin eavesdropping). Anti-spam, rate limits, and anti-EMP-farming remain active. |
| 18 | Age Eligibility | **18+ strictly required** (mandatory explicit age & terms confirmation at onboarding; immediate account suspension if underage status is reported and confirmed). |
| 19 | Media Communication | Text, images and audio only. Authorized recipients can retrieve committed attachments after sender logout under #11. The former WebRTC suite remains a historical option. Its PoC checks remain open. |
| 20 | Language & Internationalization | **Responder language registration + asker target language preference + dynamic routing**. Initial UI in Japanese (`ja`) and English (`en`); full Unicode support; no auto-translation. |
| 21 | Brand & Evolutionary Scope | Official name **NE3XS**. Heterogeneous Intelligence Network with `inference_mode` (`human`, `ai`, `hybrid`, `auto`) designed into the provider abstraction from Day 1. |
| 22 | Operations & Governance | **Build Once, Operate Autonomously** + fail-safe circuit breakers + critical anomaly alerts + **Dots maintenance** (strictly prohibiting direct EMP ledger edits or unverified releases). |
| 23 | Resource Limits & Scalability | **Dynamic resource throttling, waiting queues, and EMP priority ordering** within free-tier / 10 GB limits. **Zero paid auto-scaling.** |
| 24 | Launch Policy | **Public general registration** (open signup for 18+ users via Passkey) once technical PoC and legal/trademark `UNCERTAIN` gates are cleared. |

---

## 3. Recommended Technology Stack

Designed for maximum compatibility with **ChatGPT Sites** and clean one-shot implementation by Dots:
- **Frontend & Full-Stack Framework:** Next.js (App Router) + React + TypeScript + Tailwind CSS.
- **Client Local-First Storage:** IndexedDB (structured DAG conversations, prompts, responses, ratings, local search index) + OPFS (Origin Private File System for user-retained P2P media blobs).
- **Server Persistence:** PostgreSQL (canonical schema in `migrations/0001_initial_schema.sql` & `docs/DATABASE_SCHEMA.md`). If ChatGPT Sites provides a managed SQL engine variant during PoC, all constraints, transactions, and indexes MUST preserve exact semantic parity.
- **Authentication:** `@simplewebauthn/server` + `@simplewebauthn/browser` (WebAuthn / FIDO2 Passkeys).
- **Realtime Transport:** WebSocket or Server-Sent Events (SSE) with mandatory automatic fallback to **Adaptive HTTP Polling** (`docs/ARCHITECTURE.md` §5).
- **Media delivery.** See the [authenticated attachment API](API_SPEC.md#51-current-attachment-delivery) for current D1/R2 delivery. The [WebRTC protocol](P2P_MEDIA_PROTOCOL.md) describes the historical transport option.

---

## 4. User Experience & Generative-AI-Style UI Specification

NE3XS MUST look and feel like a modern, high-craft generative AI workspace—not an IRC chatroom.

### 4.1 Layout & Visual Design
- **Theme:** Light and Dark mode (respecting system preference with manual toggle), responsive desktop + mobile layout.
- **Left Sidebar (Collapsible):**
  - **New Prompt / New Thread** button.
  - **Local Conversation History** (loaded instantaneously from IndexedDB; indicates server-sync status vs. local-archived status).
  - **Mode Switcher Pill:** `Ask (質問)` | `Answer (回答)` | `Idle (待機停止)`.
  - **EMP Wallet Summary:** Current available balance, reserved (escrowed) balance, and quick link to Ledger History.
- **Main Stage — Ask Mode:**
  - **Inference Mode Selector** (header bar): `Human` (active in Phase 1); `AI`, `Hybrid`, `Auto` visible only when `FF_AI_INFERENCE_PROVIDERS=true` (or shown as clearly labeled "Coming Soon" roadmap indicator if desired, never deceptive).
  - **Conversation DAG View:** Displays prompt turns and collapsible/switchable response cards from ephemeral responders (`Human #8F2A`, `Human #C91E`).
  - **Multi-Response Controls:** Sort toggle (`Chronological` / `Highest Rated` / `By Responder`), star rating (`1–5`), voluntary EMP tip/bounty release button, "Use as context branch" checkbox, and Report/Block actions.
  - **Prompt Composer:**
    - Routing mode selector (`Adaptive` default, `Unicast`, `Multicast`, `Broadcast`).
    - Target language selector + optional expertise tags.
    - **Context Window Drawer:** Shows selected parent messages (e.g., `4 / 32 messages`, char count), allows toggling individual messages or upgrading cap via EMP.
    - Optional **Bounty / Priority / Fan-Out / TTL Extension** EMP spend preview (shows exact micro-EMP cost before submit).
    - Image and audio attachments under #11 and #19.
- **Main Stage — Answer Mode:**
  - **Responder Status Bar:** Active concurrency slider (`1–10` concurrent prompts), registered languages, self-declared expertise tags (with explicit disclaimer: *"Self-declared interest/skill tags — not verified professional licenses"*), and a TURN-only privacy toggle in the historical WebRTC design only.
  - **Incoming Prompt Queue:** Live queue of prompts routed to the responder, showing prompt text, asker-selected context window, target language, tags, optional EMP bounty, and remaining TTL.
  - **Actions per Prompt:** `Answer` (opens reply composer; allows sending multiple consecutive replies to the same prompt), `Skip` (frees slot immediately without harsh penalty), `Report`, `Block`.
  - **Drafting Aid:** Displays estimated EMP reward range (clearly marked as *estimated, awarded only upon asker high rating*).
- **Onboarding & Age Gate:**
  - First visit presents concise Terms of Service, Privacy Notice, EMP Non-Monetary Policy, and an explicit **18+ age attestation checkbox**.
  - Passkey creation (`navigator.credentials.create`) registers the account in one step—no email or password form.

---

## 5. Functional Requirements Summary

| Module | Governing Spec | Core Requirements |
|---|---|---|
| **Auth & Accounts** | `docs/SECURITY.md`, `docs/API_SPEC.md` | WebAuthn Passkey registration/login/multi-device passkey add, 18+ terms acceptance record, session rotation, account self-delete/suspension. |
| **Prompt DAG & Context** | `docs/ARCHITECTURE.md`, `docs/DATABASE_SCHEMA.md` | Create root or branched prompts referencing explicit `context_message_ids[]`; enforce max context messages & total UTF-8 byte budget; sync to client IndexedDB. |
| **Adaptive Parallel Routing** | `docs/ROUTING_PROTOCOL.md` | Dispatch prompt to initial wave $n_0$, dynamically expand if unanswered within timeout $T_w$, halt expansion on first valid response, score candidates via Human-MoE + language + exploration + load. |
| **One-to-Many Responses** | `docs/API_SPEC.md`, `docs/DATABASE_SCHEMA.md` | Responders with active assignment submit 1 or more responses until prompt expires or closes; ephemeral alias assigned per `(prompt_id, user_id)`. |
| **EMP Economy & Ledger** | `docs/EMP_PROTOCOL.md` | Double-entry append-only ledger in integer micro-EMP; Controlled Mining on asker rating $\ge 4$; voluntary bounties (escrow + release/refund); utility sinks (priority, fan-out, context, TTL). |
| **Attachments** | `docs/API_SPEC.md` §5.1, `docs/P2P_MEDIA_PROTOCOL.md` | Authenticated image and audio delivery with expiry and revocation. WebRTC remains a historical option subject to its PoC checks. |
| **Moderation & Safety** | `docs/SECURITY.md` | User-initiated `reports` (with optional user-selected evidence snapshot for P2P media), instant user-to-user `blocks` (prevents future routing), anti-spam & anti-collusion enforcement. |
| **Autonomous Ops** | `docs/DEPLOYMENT.md`, `docs/ARCHITECTURE.md` | Self-healing TTL garbage collection, storage-watermark shedding (80% soft / 90% hard of 10 GB), circuit-breaker feature flags, anomaly webhook alerts. |

---

## 6. Non-Functional Requirements & Hard Invariants

1. **Performance:** Prompt creation API p95 `< 300ms`; routing initial dispatch `< 1,000ms` under nominal load; Local-first history load `< 100ms` from IndexedDB.
2. **Storage Discipline:** Total server DB footprint MUST remain strictly below `10 GB` (ChatGPT Sites limit). Automated GC purges expired prompts, expired signaling messages, and stale queue assignments every 15 minutes.
3. **Zero Paid Scaling:** Under traffic spikes, the system degrades gracefully via dynamic rate limits, waiting queues, and EMP priority ordering—never provisioning paid infrastructure.
4. **Consistency:** All EMP ledger mutations execute under `SERIALIZABLE` or row-locked (`SELECT ... FOR UPDATE`) ACID transactions with mandatory `Idempotency-Key`.
5. **Security & Privacy:** HTTPS-only, strict CSP, CSRF protection on state-changing routes, zero exposure of persistent `user_id` across prompts, zero plaintext secrets in repo or logs.

---

## 7. Acceptance Rubric (`PASS` / `FAIL` / `UNCERTAIN`)

Every milestone build submitted by Dots MUST be evaluated against this strict rubric:

### Technical `PASS` Criteria (All Required)
- [ ] All 8 ChatGPT Sites PoC items executed and documented (`docs/DEPLOYMENT.md` §2).
- [ ] Database migration (`migrations/0001_initial_schema.sql`) applies cleanly with zero errors.
- [ ] Automated unit, integration, and concurrency test suites pass 100% (including concurrent EMP debit/mint stress test proving zero negative balances and single-mint enforcement).
- [ ] **Real Multi-User E2E Verification:** Executed on the live deployed environment with **at least 2 independent Passkey accounts** in isolated browser contexts, verifying:
  1. 18+ onboarding & Passkey signup/login.
  2. Prompt submission with variable context window & Adaptive Parallel Routing.
  3. Responder receiving prompt, sending multiple consecutive responses, and seeing per-prompt ephemeral IDs.
  4. Asker rating response ($\ge 4$) and verifying exact Controlled Mining EMP credit in double-entry ledger.
  5. Asker spending EMP (e.g., bounty or TTL extension) and verifying atomic balance/escrow update.
  6. Blocking a user and confirming subsequent prompts are never routed to them.
  7. Submitting a report and verifying audit log creation without exposing non-participant data.
  8. Refreshing/reloading and confirming Local-first IndexedDB persistence.

### Automatic `FAIL` Conditions
- Any negative wallet balance, double-mint on the same response, or client-forged EMP credit.
- Leaking another user's persistent `user_id` or cross-prompt identity.
- Storing user media beyond the limited encrypted delivery and formal evidence exceptions in AGENTS §3, invariant 6.
- Reporting completion based solely on mocked tests or single-user flows.
- Committing secrets or introducing paid APIs / fiat checkout / AI content surveillance.

### Mandatory `UNCERTAIN` Public-Launch Gates (External to Code)
Even when all technical tests achieve `PASS`, general public launch on `ne3xs.com` remains **`UNCERTAIN`** until the repository owner confirms:
1. **Telecommunications Business Act (電気通信事業法):** Legal determination on whether free human-to-human prompt routing requires notification (届出) with MIC (総務省).
2. **Payment Services Act (資金決済法):** Confirmation that non-purchasable, non-redeemable EMP falls outside prepaid payment instrument / crypto asset regulation.
3. **Privacy Regulations (個人情報保護法 / GDPR / etc.):** Review of published Terms of Service and Privacy Policy (including 18+ enforcement and P2P IP disclosure notice).
4. **Trademark Clearance:** Verification that `NE3XS` does not infringe existing trademarks in target jurisdictions.
