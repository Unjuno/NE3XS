# NE3XS — Database & Local-First Storage Schema Specification

**Governing Spec:** `docs/MASTER_SPEC.md`, `docs/EMP_PROTOCOL.md`, `docs/ROUTING_PROTOCOL.md`  
**Executable DDL:** `migrations/0001_initial_schema.sql` (kept strictly 1-to-1 with this document).

---

## 1. Server PostgreSQL Schema Overview (22 Tables)

Reconciled from the initial v1.0 17-table draft to support **WebAuthn Passkeys**, **Prompt-Unit DAG Routing**, **One-to-Many Async Responses**, **Controlled Mining**, **Escrowed Bounties**, **Ephemeral WebRTC Signaling**, **Separated Report Evidence**, **Feature Flags**, and **Idempotency**.

| Domain | Count | Tables | Retention Policy |
|---|---|---|---|
| **Identity & Auth** | 6 | `users`, `passkey_credentials`, `webauthn_challenges`, `sessions`, `user_settings`, `terms_acceptances` | `users` soft-deleted only (`status = 'deleted'`); `challenges` 5m TTL; `sessions` 7d TTL |
| **Prompt DAG & Routing** | 4 | `prompts`, `prompt_assignments`, `responses`, `responder_tag_stats` | `prompts`/`responses` short-term TTL (24h–168h) + 24h sync grace, then text purged |
| **EMP Economy** | 5 | `wallets`, `ledger_entries`, `mining_awards`, `bounty_escrows`, `idempotency_keys` | `wallets`/`ledger_entries`/`mining_awards` immutable/persistent; `idempotency_keys` 24h TTL |
| **P2P Signaling** | 1 | `signaling_messages` | Ephemeral **60-second TTL** (purged immediately after delivery or GC) |
| **Safety & Ops** | 6 | `blocks`, `reports`, `report_evidence`, `audit_logs`, `feature_flags`, `system_config` | `blocks`/`reports` persistent; `report_evidence` purged <=30d post-resolution; `audit_logs` trimmed >30d only under storage soft cap |

---

## 2. Key Schema Invariants & Constraints

1. **Zero Negative Balances (`wallets`):**
   - `CHECK (available_micro_emp >= 0)`
   - `CHECK (reserved_micro_emp >= 0)`
2. **Single-Mint Guarantee (`mining_awards`):**
   - `UNIQUE (response_id)` ensures a response can trigger Controlled Mining at most once.
   - `CHECK (awarded_micro_emp >= 0 AND awarded_micro_emp <= 50000000)` enforces the `50 EMP` per-response ceiling at the database layer.
3. **Immutable Append-Only Ledger (`ledger_entries`):**
   - Every mutation shares a `tx_id UUID`; the sum of `delta_micro_emp` per `tx_id` MUST equal `0`.
   - Application role MUST NOT execute `UPDATE` or `DELETE` on `ledger_entries`.
4. **Soft-Delete Account Preservation (`users`):**
   - Accounts are **soft-deleted** (`users.status = 'deleted'`, revoking all `sessions` and `passkey_credentials`, clearing `user_settings`, and refunding open escrows) rather than hard-deleted, preserving referential integrity on `wallets`, `ledger_entries`, `mining_awards`, and `reports`.
5. **Participant & Alias Integrity (`prompt_assignments`, `responses`):**
   - `UNIQUE (prompt_id, responder_id)` on `prompt_assignments` prevents duplicate dispatch to the same responder.
   - `UNIQUE (prompt_id, ephemeral_alias)` guarantees collision-free per-prompt aliases.
   - `UNIQUE (prompt_id, ephemeral_alias, sequence_no)` on `responses` orders consecutive burst replies cleanly (`1, 2, 3...`) for both human responders and future Phase 2+ AI providers (`responder_id IS NULL` when `provider_type = 'ai'`).
6. **Escrow Conservation (`bounty_escrows`):**
   - `CHECK (released_micro_emp >= 0 AND refunded_micro_emp >= 0 AND released_micro_emp + refunded_micro_emp <= total_micro_emp)`.
7. **Zero Persistent Media in Chat Tables:**
   - `prompts` and `responses` contain text and metadata only—no `BYTEA` media columns. Only isolated `report_evidence` holds optional user-submitted moderation snapshots (`<= 2 MiB`).

---

## 3. Client Local-First Schema (IndexedDB + OPFS)

Because server prompts expire after `24h–168h`, the browser is the user's **long-term personal store**.

### 3.1 IndexedDB Database: `ne3xs_local_v1`

| Object Store | Key Path | Indexes | Contents |
|---|---|---|---|
| `conversations` | `conversationId` | `updatedAt` | Local thread title, root `promptId`, created/updated timestamps, pinned flag |
| `prompts` | `promptId` | `conversationId`, `parentPromptId`, `createdAt`, `serverStatus` | Full prompt text, selected `contextSnapshot[]`, routing mode, `serverStatus` (`active` \| `expired_server` \| `archived_local_only`), `expiresAt` |
| `responses` | `responseId` | `promptId`, `responderAlias`, `createdAt`, `rating` | Full response text, `sequenceNo`, `responderAlias`, `providerType` (`human` \| `ai`), `rating`, `miningAwardedMicroEmp`, local media OPFS handles |
| `sync_meta` | `key` | — | `lastEventCursor`, `lastSyncedAt`, `schemaVersion` |

### 3.2 OPFS Directory Layout (Optional User-Saved P2P Media)
```text
/opfs-root/ne3xs-media/
  └── <promptId>/
      └── <transferId>.<ext>   # Saved only if user accepted P2P transfer & verified SHA-256
```
Users can clear local OPFS media or export/import an AES-GCM encrypted JSON backup of `ne3xs_local_v1` at any time from Settings.
