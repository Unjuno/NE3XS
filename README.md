# NE3XS

> [v89 release](docs/V89.md) · Schema 41 · [v88 benchmark](docs/V88.md). Based on Sites v83 (`517e5dc1c024df1f3117dc1bccb48e7dbafc8bb2`). See [Sites setup](SITES-README.md). The Sites project ID and diagnostic cookie verifier are omitted. Cookie-based diagnostics are disabled in this copy. The runtime migrations are in `drizzle/`. The original `migrations/` and design documents are retained for reference.

**A heterogeneous intelligence network connecting human and AI inference through adaptive routing and an EMP-based resource economy.**

*Connect Intelligence.*

- **Production Domain:** `https://ne3xs.com` (registered via Porkbun)
- **Target Hosting:** ChatGPT Sites (free-tier / 10 GB persistent storage budget)
- **Implementation & Maintenance:** Autonomous operation + Dots-assisted maintenance
- **License:** Undecided (All Rights Reserved until an explicit license is chosen by the repository owner)

---

## 1. What Is NE3XS?

NE3XS is a generative-AI-style chat platform where **inference is initially performed by humans** and progressively expanded into a **Heterogeneous Intelligence Network** combining human responders and AI models (`human`, `ai`, `hybrid`, `auto`).

Instead of locking two users into a traditional 1-to-1 random chat session, NE3XS routes **individual prompts** asynchronously to one or more qualified human responders using an **Adaptive Parallel Router** (hedged requests + Human-MoE skill/language routing). Responders can answer at their own pace—including sending multiple follow-up responses—while askers assemble branching conversation graphs (DAGs) with user-controlled context windows.

The network is completely **free to use with zero monetary payments** (no fiat checkout, no paid subscriptions, no cryptocurrency, no ads). Resource allocation and incentives are governed by **EMP**, a non-monetary, non-transferable-to-fiat internal utility point minted via **Controlled Mining** when askers rate helpful responses.

---

## 2. Core Architectural Pillars

| Pillar | Design Decision |
|---|---|
| **Routing Unit** | Prompt-level asynchronous routing with **One-to-Many** responses (multiple responders and up to 10 consecutive replies per responder allowed). |
| **Context & History** | **Variable Context Window** (asker selects included parent/branch messages, default cap 32 messages) over a **branchable conversation DAG**. |
| **Adaptive Parallel Router** | Supports `unicast`, `multicast`, `broadcast`, and `adaptive` modes. Uses hedged parallel fan-out ($P = 1 - (1 - p)^n$) with 45s presence heartbeats, dynamic expansion, and early-stop on first response. |
| **Human-MoE & Language** | Self-declared expertise tags (never displayed as licensed credentials) + per-tag reputation + exploration slots + responder language registration & asker language preference. |
| **EMP Economy** | **Controlled Mining** (DB-trigger-immutable zero-sum double-entry ledger, minted strictly once per positively rated response, capped at 50 EMP/response) + voluntary asker bounties/tips (protected by Anti-Sybil transfer gate) + deflationary utility sinks. |
| **Auth & Anonymity** | **WebAuthn / FIDO2 Passkey** authentication (no email, password, or real name required) with `Secure; HttpOnly` cookies, plus **per-prompt ephemeral anonymous IDs** (e.g., `Human #8F2A`). |
| **Temporary attachment storage** | The service stages encrypted attachments for up to 900 seconds. After attachment, access ends at the earlier of prompt expiry and 24 hours from attachment. Physical cleanup runs asynchronously. |
| **Media delivery** | Authorized recipients can retrieve images and audio after the sender disconnects. The [current scope](docs/PRODUCT_BASELINE-2026-12-27.md) covers text, images and audio only. |
| **Moderation & Safety** | **18+ only**. Post-report moderation (no AI content surveillance, no banned-word filters, no proactive admin eavesdropping), paired with PostgreSQL-native rate limiting and anti-EMP-farming controls. |
| **Operations** | **Build Once, Operate Autonomously**: single-flight opportunistic GC, fail-safe circuit breakers, zero paid auto-scaling, critical anomaly alerts, and Dots maintenance boundaries. |

---

## 3. Repository Structure

```text
NE3XS/
├── README.md                           # Project overview and documentation index
├── AGENTS.md                           # Mandatory execution runbook & guardrails for Dots / AI coding agents
├── SECURITY.md                         # Public security policy, secret hygiene, and vulnerability reporting
├── CONTRIBUTING.md                     # Spec-first workflow, testing, and review requirements
├── .gitignore                          # Git ignore rules (secrets, build outputs, local DBs)
├── .env.example                        # Documented environment variables & feature flags
├── docs/
│   ├── MASTER_SPEC.md                  # Authoritative Master Build Specification (v2.0)
│   ├── ARCHITECTURE.md                 # System architecture, Local-first DAG, Phase 1–5 AI abstraction, Single-Flight GC
│   ├── DATABASE_SCHEMA.md              # PostgreSQL DDL (24 tables), indexes, TTL/GC policies, and client IndexedDB/OPFS schema
│   ├── API_SPEC.md                     # REST, monotonic sync cursor, RBAC mod/audit/admin, and WebRTC Signaling API contract
│   ├── ROUTING_PROTOCOL.md             # Adaptive Parallel Router, 45s presence heartbeat, Human-MoE scoring, priority queues
│   ├── EMP_PROTOCOL.md                 # Zero-sum double-entry journal, mixed-lang token formula + test vectors, Anti-Sybil rules
│   ├── P2P_MEDIA_PROTOCOL.md           # WebRTC DataChannel/MediaStream, chunking, TURN-only privacy, Feature Flags
│   ├── SECURITY.md                     # WebAuthn Passkeys, ephemeral ID cryptography, blob: CSP, RBAC, post-report moderation
│   ├── DEPLOYMENT.md                   # ChatGPT Sites 8-item PoC gate, Porkbun DNS & RP_ID cutover, autonomous ops, legal gates
│   ├── TESTING_AND_ACCEPTANCE.md       # Deterministic unit, concurrency, security, and 2-user live E2E verification matrix
│   └── SPEC_INSPECTION_CHECKLIST.md    # 1-page INV-01..10 & REQ-01..24 traceability matrix for auditing Dots's implementation
├── migrations/
│   └── 0001_initial_schema.sql         # Executable PostgreSQL initial schema migration (24 tables, immutability triggers, seed flags)
├── scripts/
│   └── verify_spec.py                  # Zero-dependency automated spec, SQL, feature-flag, EMP math & secret-hygiene verifier
├── src/                                # (To be implemented by Dots)
└── tests/                              # (To be implemented by Dots)
```

---

## 4. Quickstart for Implementation & Inspection

1. **Verify Specification Integrity:** Run `python3 scripts/verify_spec.py` (must report `PASS` with `0` errors).
2. **Read `AGENTS.md` first.** It defines hard invariants, forbidden shortcuts, and the mandatory **8-item ChatGPT Sites PoC Gate** that must pass before full application build-out.
3. **Read `docs/MASTER_SPEC.md`** and **`docs/SPEC_INSPECTION_CHECKLIST.md`** as the single source of truth for requirements, traceability, and acceptance criteria (`PASS` / `FAIL` / `UNCERTAIN`).
4. **Apply `migrations/0001_initial_schema.sql`** against the target PostgreSQL database (or verify exact parity if adapted to the ChatGPT Sites managed persistence layer during the PoC).
5. **Validate against `docs/TESTING_AND_ACCEPTANCE.md`** with two independent real Passkey accounts in the target environment before reporting `PASS`. Never report `PASS` based solely on mocks or single-user tests.

---

## 5. Pre-Launch Legal & Verification Notice

Before public general availability on `ne3xs.com`, the following items are explicitly tracked as **`UNCERTAIN` launch gates** in `docs/MASTER_SPEC.md` and `docs/DEPLOYMENT.md` and must be verified by the repository owner / legal counsel:
- Applicability of Japan's **Telecommunications Business Act (電気通信事業法)** notification/registration requirements (even for free services).
- Confirmation of non-applicability under the **Payment Services Act (資金決済法)** for non-purchasable, non-redeemable EMP points.
- Compliance with the **Act on the Protection of Personal Information (個人情報保護法)** and international equivalents.
- **Trademark clearance** for the `NE3XS` brand name.
