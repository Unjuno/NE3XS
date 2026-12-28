# NE3XS — Deployment, ChatGPT Sites PoC & Autonomous Operations Guide

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Governing Spec:** `docs/MASTER_SPEC.md` (Decisions #22, #23, #24)  
**Target Domain:** `https://ne3xs.com` (Porkbun)  
**Target Hosting:** ChatGPT Sites (free-tier Plus/Pro hosting through 2027-01-31 per platform terms; 10 GB persistent storage cap)

---

## 1. Deployment Philosophy: "Build Once, Operate Autonomously"

NE3XS is engineered to run indefinitely without constant manual intervention or paid cloud auto-scaling:
- **Zero Paid Auto-Scaling:** Traffic spikes are absorbed via waiting queues, dynamic rate limits, and EMP priority ordering (`docs/ROUTING_PROTOCOL.md` §5).
- **Self-Managing Storage:** Automated 15-minute Single-Flight GC (`gc_lease`) and 70%/80%/90% storage watermarks (`docs/ARCHITECTURE.md` §6) prevent ever breaching the 10 GB ChatGPT Sites cap.
- **Fail-Safe Feature Isolation:** Any non-core subsystem (media, AI providers, prompt writes) can be cleanly isolated via `feature_flags`.
- **Exception-Only Alerting:** Critical anomalies (ledger invariant failure, DB storage `>= 70%`, sustained 5xx spike) emit a single deduplicated alert to `ALERT_WEBHOOK_URL` rather than noisy logs.

---

## 2. Mandatory Pre-Build Gate: 8-Item ChatGPT Sites PoC

Before Dots implements the full NE3XS application, **all 8 items below MUST be tested directly on ChatGPT Sites** and recorded in a PoC verification log (`PASS` / `FAIL` + fallback selected):

| # | PoC Test | Success Criterion | Documented Fallback if Platform Restricts |
|---|---|---|---|
| **1** | **Persistent Shared DB** | Data written by User A survives server restart and is readable by User B. | Adapt SQL dialect to ChatGPT Sites managed DB while preserving ACID, immutability triggers & `CHECK` constraints. |
| **2** | **Passkey Auth & Cookies** | `WebAuthn` registration & login succeed on deployed HTTPS origin; `Secure; HttpOnly; SameSite=Lax` cookie persists across reloads. | During preview PoC, temporarily match `WEBAUTHN_RP_ID` to preview host; switch to `ne3xs.com` and wipe PoC test accounts before public launch. |
| **3** | **Atomic EMP Transaction** | 20 concurrent requests attempting to spend from a `10 EMP` wallet result in exact `>= 0` balance and zero double-spends. | Enforce `SERIALIZABLE` / row-locked SQL transaction; **no fallback permitted** (hard invariant). |
| **4** | **Realtime Transport** | Verify whether WebSocket or SSE connections stay open for `> 60s`. | Automatically set `TRANSPORT_MODE=polling` using `GET /api/sync/events` + `X-Poll-Interval-Ms`. |
| **5** | **WebRTC Signaling Relay** | Browser A sends SDP offer + ICE candidates via server; Browser B receives within `< 3s` and returns SDP answer. | Use HTTP polling transport for signaling if WebSocket is unavailable. |
| **6** | **WebRTC DataChannel Transfer** | Transfer a `1 MiB` image in `16 KiB` chunks between two independent browsers with exact SHA-256 verification. | Keep `FF_MEDIA_*=false` until verified; text chat remains fully operational. |
| **7** | **STUN / TURN Connectivity** | Connect two browsers on separate networks (e.g., Wi-Fi + cellular); test `iceTransportPolicy: 'relay'` if TURN is configured. | Display IP-exposure warning if TURN is unavailable; keep live calls `FF_MEDIA_LIVE_*=false`. |
| **8** | **Public URL & `ne3xs.com` DNS** | `https://ne3xs.com/api/health` returns `200 OK` over valid TLS certificate. | Complete Porkbun DNS binding before public signup opens. |

---

## 3. Domain & DNS Configuration (`ne3xs.com` via Porkbun)

1. Wait for Porkbun initial domain registration & propagation to finalize.
2. In Porkbun DNS management for `ne3xs.com`:
   - Configure the `ALIAS`/`ANAME` or `A`/`CNAME` records required by ChatGPT Sites custom domain onboarding.
   - Enable Porkbun **WHOIS Privacy** (free) and **Auto-Renew**.
   - Configure `CAA` record permitting the hosting platform's TLS certificate authority.
3. **WebAuthn `RP_ID` Cutover Rule:** Passkeys are cryptographically bound to `RP_ID` and cannot migrate from a preview subdomain to `ne3xs.com`. Before opening public registration:
   - Set `WEBAUTHN_RP_ID=ne3xs.com` and `WEBAUTHN_ORIGIN=https://ne3xs.com`.
   - Wipe any preview-origin PoC test accounts from the database.
   - Run `POST /api/admin/bootstrap` once for the owner account and unset `ADMIN_BOOTSTRAP_RECOVERY_TOKEN`.
4. **Secret Hygiene:** Never store Porkbun API keys or DNS credentials in this repository.

---

## 4. Dots Post-Launch Maintenance Protocol

When Dots is invoked to inspect anomalies or apply patches:
1. **Read-Only Diagnosis First:** Inspect `/api/health`, `/api/audit/ledger-invariants`, storage watermark state, and error logs.
2. **Spec Verification:** Run `python3 scripts/verify_spec.py` before opening any spec or migration PR.
3. **Test Before Deploy:** Every fix must pass unit, concurrency, security, and 2-user E2E tests (`docs/TESTING_AND_ACCEPTANCE.md`) before production deployment.
4. **Hard Prohibitions:** Dots MUST NEVER manually edit `wallets` or `ledger_entries` (also blocked at DB level by `trg_ledger_entries_immutable`), bypass Passkey/18+ checks, or activate paid external services.

---

## 5. Pre-Launch Legal & Regulatory Checklist (`UNCERTAIN` Gates)

The following items are **outside automated engineering verification** and remain `UNCERTAIN` until explicitly resolved by the repository owner prior to public launch:

- [ ] **Telecommunications Business Act (電気通信事業法):** Confirm with MIC (総務省) / legal counsel whether free human-to-human prompt routing requires Telecommunications Business notification (届出) in Japan, including cross-border applicability.
- [ ] **Payment Services Act (資金決済法):** Confirm that non-purchasable, non-redeemable, closed-loop EMP points are excluded from prepaid payment instrument and crypto-asset regulations.
- [ ] **Privacy Policy & APPI (個人情報保護法):** Publish clear Terms of Service & Privacy Policy covering 18+ restriction, Passkey-only minimal data collection, local-first storage, P2P IP disclosure, and post-report evidence retention (`<= 30 days`).
- [ ] **Trademark Search:** Verify `NE3XS` availability in Japan (J-PlatPat) and primary international classes (Class 9 / 38 / 42).
