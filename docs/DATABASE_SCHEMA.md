# NE3XS — Database & Local-First Storage Schema Specification

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Governing Spec:** `docs/MASTER_SPEC.md`, `docs/EMP_PROTOCOL.md`, `docs/ROUTING_PROTOCOL.md`  
**Executable DDL:** `migrations/0001_initial_schema.sql` (kept strictly 1-to-1 with this document).

---

## 1. Server PostgreSQL Schema Overview (24 Tables)

Reconciled from the initial v1.0 17-table draft and hardened for zero-Redis serverless operation on ChatGPT Sites.

| Domain | Count | Tables | Retention Policy |
|---|---|---|---|
| **Identity & Auth** | 6 | `users`, `passkey_credentials`, `webauthn_challenges`, `sessions`, `user_settings`, `terms_acceptances` | `users` soft-deleted only (`status = 'deleted'`); `challenges` 5m TTL (binds `age_confirmed` & `terms_version` server-side); `sessions` 7d TTL |
| **Prompt DAG & Routing** | 4 | `prompts`, `prompt_assignments`, `responses`, `responder_tag_stats` | `prompts`/`responses` short-term TTL (24h–168h) + 24h sync grace, then text purged |
| **EMP Economy** | 5 | `wallets`, `ledger_entries`, `mining_awards`, `bounty_escrows`, `idempotency_keys` | `wallets`/`ledger_entries`/`mining_awards` immutable/persistent; `idempotency_keys` 24h TTL |
| **Realtime Sync & P2P** | 2 | `user_events`, `signaling_messages` | `user_events` monotonic `BIGSERIAL` 24h TTL (zero missed events); `signaling_messages` ephemeral **60-second TTL** (`<= 16 KiB` JSON cap) |
| **Safety, Rate Limits & Ops** | 7 | `blocks`, `reports`, `report_evidence`, `rate_limit_buckets`, `audit_logs`, `feature_flags`, `system_config` | `blocks` includes opaque `block_ref`; `rate_limit_buckets` GC-purged every 15m; `report_evidence` purged `<= 30d` post-resolution; `system_config` includes single-flight `gc_lease` |

---

## 2. Key Schema Invariants & Constraints

1. **Zero Negative Balances (`wallets`):**
   - `CHECK (available_micro_emp >= 0)` and `CHECK (reserved_micro_emp >= 0)`.
2. **Exact Double-Entry Zero-Sum Conservation (`ledger_entries`):**
   - Every transaction (`tx_id`) writes balanced rows summing strictly to `0`.
   - Escrow reserves move between `(user:<id>, 'available')` and `(user:<id>, 'reserved')` buckets—never double-counted against a separate system escrow account.
   - Physically guarded against `UPDATE`/`DELETE` via `trg_ledger_entries_immutable`, with strict `account_id <-> bucket` regex/enum `CHECK` preventing malformed account IDs or bucket mismatches.
3. **Single-Mint & Rating Immutability (`mining_awards`, `responses`):**
   - `UNIQUE (response_id)`, `CHECK (awarded_micro_emp BETWEEN 0 AND 50000000)`, `awarded_micro_emp <-> ledger_tx_id/cap_reason` consistency `CHECK`, plus `trg_mining_awards_immutable` and `trg_responses_rating_immutable`.
4. **Soft-Delete Account Preservation (`users`):**
   - Accounts are **soft-deleted** (`users.status = 'deleted'`, revoking all `sessions` and `passkey_credentials`, refunding open escrows, clearing `user_settings`) rather than hard-deleted, preserving referential integrity on `wallets`, `ledger_entries`, `mining_awards`, and `reports`.
5. **Participant, Alias & Burst Caps (`prompt_assignments`, `responses`, `prompts`):**
   - `UNIQUE (prompt_id, responder_id)` and `UNIQUE (prompt_id, ephemeral_alias)` on `prompt_assignments`.
   - `UNIQUE (prompt_id, ephemeral_alias, sequence_no)` on `responses` with `sequence_no BETWEEN 1 AND 10` (caps consecutive burst replies at 10 per responder per prompt) and `octet_length(body_text) <= 16384`.
   - `prompts.body_text` capped at `16,384` UTF-8 bytes.
6. **Hot-Path Performance Indexes (`users`, `user_settings`, `prompts`, `bounty_escrows`):**
   - Partial index `idx_users_answer_online` for 45s presence filtering, GIN indexes `idx_user_settings_languages_gin` & `idx_user_settings_tags_gin` for Human-MoE candidate matching, `idx_prompts_conversation` for DAG hydration, `idx_prompts_queued_priority` for priority-queue dequeue, `idx_prompts_purge_due` for O(log N) 15-minute GC, and `idx_bounty_escrows_asker_id` for escrow reconciliation & suspension/deletion refunds.
7. **Zero Persistent Media in Chat Tables:**
   - `prompts` and `responses` contain text and metadata only. Only isolated `report_evidence` holds optional user-submitted moderation snapshots (`<= 2 MiB`).

---

## 3. Client Local-First Schema (IndexedDB + OPFS)

Because server prompts expire after `24h–168h`, the browser is the user's **long-term personal store**.

### 3.1 IndexedDB Database: `ne3xs_local_v1`

| Object Store | Key Path | Indexes | Contents |
|---|---|---|---|
| `conversations` | `conversationId` | `updatedAt` | Local thread title, root `promptId`, created/updated timestamps, pinned flag |
| `prompts` | `promptId` | `conversationId`, `parentPromptId`, `createdAt`, `serverStatus` | Full prompt text, selected `contextSnapshot[]`, routing mode, `serverStatus` (`active` \| `expired_server` \| `archived_local_only`), `expiresAt` |
| `responses` | `responseId` | `promptId`, `responderAlias`, `createdAt`, `rating` | Full response text, `sequenceNo`, `responderAlias`, `providerType` (`human` \| `ai`), `rating`, `miningAwardedMicroEmp`, local media OPFS handles |
| `sync_meta` | `key` | — | `lastEventId` (monotonic `user_events.id` integer cursor), `lastSyncedAt`, `schemaVersion` |

### 3.2 OPFS Directory Layout (Optional User-Saved P2P Media)
```text
/opfs-root/ne3xs-media/
  └── <promptId>/
      └── <transferId>.<ext>   # Saved only if user accepted P2P transfer & verified SHA-256
```
Users can clear local OPFS media or export/import an AES-GCM encrypted JSON backup of `ne3xs_local_v1` at any time from Settings.
