# Contributing to NE3XS

NE3XS follows a **spec-first, invariant-verified** development workflow.

## 1. Spec-First Discipline

1. Before adding or changing behavior, update the corresponding document under `docs/` (`MASTER_SPEC.md`, `API_SPEC.md`, `DATABASE_SCHEMA.md`, `ROUTING_PROTOCOL.md`, `EMP_PROTOCOL.md`, `P2P_MEDIA_PROTOCOL.md`, `SECURITY.md`, or `DEPLOYMENT.md`).
2. Keep `migrations/` strictly synchronized with `docs/DATABASE_SCHEMA.md`.
3. Never weaken any hard invariant listed in `AGENTS.md` Section 3.

## 2. Pull Request Requirements

Every pull request must include:
- Clear summary of changes and linked spec section(s).
- Automated unit and integration tests covering happy paths, edge cases, and concurrency/security boundaries.
- Clean `python3 scripts/verify_spec.py` output (`0` errors) and completed `docs/SPEC_INSPECTION_CHECKLIST.md` Sign-Off Record.
- Verification that no secrets, `.env` files, or real user data are included.
- For EMP or routing changes: deterministic simulation or concurrency test output proving zero negative balances and invariant compliance.

## 3. Verification Standards

- Mocks alone are **insufficient** to close end-to-end feature milestones.
- Multi-user flows (prompt routing, One-to-Many responses, EMP mining, WebRTC P2P, reporting/blocking) must be verified with at least two independent Passkey accounts.
- Legal and regulatory items remain explicitly tracked as `UNCERTAIN` until formally cleared outside engineering.
