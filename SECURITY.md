# Security Policy

## Public Repository Hygiene

`Unjuno/NE3XS` is a **public repository**. The following artifacts must **never** be committed to git history, issues, or pull requests:
- API keys, session secrets, WebAuthn private keys, or `ALIAS_HMAC_SECRET` values
- TURN server credentials or Porkbun DNS API keys
- Administrator tokens or database connection strings containing real credentials
- Real user data, session cookies, IP addresses, or moderation report payloads

## Security Architecture Summary

Full security specifications are maintained in [`docs/SECURITY.md`](docs/SECURITY.md). Key controls include:
- **Passwordless Passkey Authentication:** WebAuthn / FIDO2 (`Secure; HttpOnly; SameSite=Lax` cookies) with strict origin and `RP_ID` validation.
- **Per-Prompt Ephemeral Anonymity:** Cryptographically derived per-prompt aliases prevent cross-prompt responder tracking.
- **Temporary image and audio storage.** R2 stores AES-GCM ciphertext and D1 stores server-side key material. The service can decrypt attachments for authorized recipients, including while the sender is offline. Access checks enforce expiry, blocks and revocation. [Retention limits](docs/PRODUCT_BASELINE-2026-12-27.md) apply even when a prompt has a longer lifetime. Physical deletion runs asynchronously with retries.
- **Post-Report Moderation Without Mass Surveillance:** No automated AI conversation scanning or proactive admin eavesdropping; abuse is handled via user reports, strict rate limits, and anti-EMP-farming controls.
- **Immutable Financial-Grade Ledger Controls:** Server-authoritative ACID transactions, double-entry append-only ledger, and idempotency keys protect EMP integrity.

## Reporting a Vulnerability

If you discover a security vulnerability in NE3XS:
1. **Do not** open a public GitHub issue with exploit details.
2. Use GitHub Private Vulnerability Reporting (Security Advisories) on `Unjuno/NE3XS` or contact the maintainer privately via the repository owner's profile contact.
3. Include reproduction steps, affected endpoints/components, and potential impact.
4. Critical vulnerabilities affecting authentication, ledger integrity, participant isolation, or secret exposure will trigger the relevant fail-safe circuit breaker (`FF_EMP_MUTATIONS_PAUSED`, `FF_MAINTENANCE_READONLY`, or feature-level flag) immediately upon verification.
