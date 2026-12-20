-- ============================================================================
-- NE3XS Initial PostgreSQL Schema Migration (0001_initial_schema.sql)
-- Authoritative Reference: docs/DATABASE_SCHEMA.md & docs/MASTER_SPEC.md v2.0
-- Policy: Users are soft-deleted (status = 'deleted') to preserve append-only
--         EMP ledger conservation and mining_awards referential integrity.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Identity, Passkeys (WebAuthn/FIDO2), Sessions, Settings & Terms
-- ----------------------------------------------------------------------------

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'moderator', 'auditor', 'admin', 'owner')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
  mode TEXT NOT NULL DEFAULT 'idle' CHECK (mode IN ('ask', 'answer', 'idle')),
  age_verified_18 BOOLEAN NOT NULL CHECK (age_verified_18 = TRUE),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fast candidate lookup for online responders in Answer mode (45s presence heartbeat)
CREATE INDEX idx_users_answer_online ON users(last_seen_at DESC) WHERE status = 'active' AND mode = 'answer';

CREATE TABLE passkey_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key_cbor BYTEA NOT NULL,
  sign_count BIGINT NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
  transports TEXT[] NOT NULL DEFAULT '{}',
  device_label TEXT NOT NULL DEFAULT 'Passkey',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);

CREATE INDEX idx_passkey_credentials_user_id ON passkey_credentials(user_id);

CREATE TABLE webauthn_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge TEXT NOT NULL UNIQUE,
  flow TEXT NOT NULL CHECK (flow IN ('register', 'login', 'add_passkey')),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  age_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  terms_version TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_webauthn_challenges_expires ON webauthn_challenges(expires_at);

CREATE TABLE sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE user_settings (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ui_locale TEXT NOT NULL DEFAULT 'ja' CHECK (ui_locale IN ('ja', 'en')),
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light', 'dark', 'system')),
  languages TEXT[] NOT NULL DEFAULT ARRAY['ja'] CHECK (cardinality(languages) >= 1 AND cardinality(languages) <= 10),
  expertise_tags TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(expertise_tags) <= 15),
  max_concurrent_prompts SMALLINT NOT NULL DEFAULT 3 CHECK (max_concurrent_prompts BETWEEN 1 AND 10),
  webrtc_relay_only BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_user_settings_languages_gin ON user_settings USING GIN (languages);
CREATE INDEX idx_user_settings_tags_gin ON user_settings USING GIN (expertise_tags);

CREATE TABLE terms_acceptances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  terms_version TEXT NOT NULL,
  age_attested_18 BOOLEAN NOT NULL CHECK (age_attested_18 = TRUE),
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, terms_version)
);

-- ----------------------------------------------------------------------------
-- 2. Prompt DAG, Adaptive Parallel Routing & One-to-Many Responses
-- ----------------------------------------------------------------------------

CREATE TABLE prompts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL,
  parent_prompt_id UUID REFERENCES prompts(id) ON DELETE SET NULL,
  asker_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  inference_mode TEXT NOT NULL DEFAULT 'human' CHECK (inference_mode IN ('human', 'ai', 'hybrid', 'auto')),
  routing_mode TEXT NOT NULL DEFAULT 'adaptive' CHECK (routing_mode IN ('unicast', 'multicast', 'broadcast', 'adaptive')),
  target_responder_count SMALLINT NOT NULL DEFAULT 3 CHECK (target_responder_count BETWEEN 1 AND 30),
  target_language TEXT NOT NULL DEFAULT 'ja',
  expertise_tags TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(expertise_tags) <= 8),
  body_text TEXT CHECK (body_text IS NULL OR octet_length(body_text) <= 16384), -- Purged to NULL after expires_at + 24h sync grace
  context_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb, -- Purged to '[]' after sync grace
  context_message_cap SMALLINT NOT NULL DEFAULT 32 CHECK (context_message_cap IN (32, 64)),
  priority_tier SMALLINT NOT NULL DEFAULT 0 CHECK (priority_tier IN (0, 1, 2)),
  current_wave SMALLINT NOT NULL DEFAULT 0 CHECK (current_wave >= 0),
  expansion_stopped BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('queued', 'open', 'closed', 'expired', 'purged')),
  next_wave_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  purged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_prompts_asker_created ON prompts(asker_id, created_at DESC);
CREATE INDEX idx_prompts_status_expires ON prompts(status, expires_at);
CREATE INDEX idx_prompts_wave_schedule ON prompts(status, expansion_stopped, next_wave_at) WHERE status IN ('queued', 'open');
CREATE INDEX idx_prompts_conversation ON prompts(conversation_id, created_at ASC);
CREATE INDEX idx_prompts_queued_priority ON prompts(priority_tier DESC, created_at ASC) WHERE status = 'queued';
CREATE INDEX idx_prompts_purge_due ON prompts(expires_at ASC) WHERE purged_at IS NULL;

CREATE TABLE prompt_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prompt_id UUID NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
  responder_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  ephemeral_alias TEXT NOT NULL,
  wave_number SMALLINT NOT NULL DEFAULT 0 CHECK (wave_number >= 0),
  is_exploration_slot BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'dispatched' CHECK (status IN ('dispatched', 'viewed', 'answered', 'skipped', 'timed_out', 'expired')),
  dispatched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  viewed_at TIMESTAMPTZ,
  first_answered_at TIMESTAMPTZ,
  timeout_at TIMESTAMPTZ NOT NULL,
  UNIQUE (prompt_id, responder_id),
  UNIQUE (prompt_id, ephemeral_alias)
);

CREATE INDEX idx_assignments_responder_active ON prompt_assignments(responder_id, status) WHERE status IN ('dispatched', 'viewed');
CREATE INDEX idx_assignments_prompt_status ON prompt_assignments(prompt_id, status);
CREATE INDEX idx_assignments_timeout ON prompt_assignments(status, timeout_at) WHERE status IN ('dispatched', 'viewed');

CREATE TABLE responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prompt_id UUID NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
  assignment_id UUID REFERENCES prompt_assignments(id) ON DELETE SET NULL,
  responder_id UUID REFERENCES users(id) ON DELETE RESTRICT, -- NULL only for future Phase 2+ AI provider responses
  provider_type TEXT NOT NULL DEFAULT 'human' CHECK (provider_type IN ('human', 'ai')),
  provider_id TEXT NOT NULL DEFAULT 'human', -- 'human' or AI model identifier in Phase 2+
  ephemeral_alias TEXT NOT NULL,
  sequence_no INTEGER NOT NULL DEFAULT 1 CHECK (sequence_no BETWEEN 1 AND 10), -- Max 10 consecutive burst replies per responder per prompt
  body_text TEXT CHECK (body_text IS NULL OR octet_length(body_text) <= 16384), -- Purged after prompt expires_at + 24h sync grace
  token_count_estimate INTEGER NOT NULL DEFAULT 0 CHECK (token_count_estimate >= 0),
  rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
  rated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (prompt_id, ephemeral_alias, sequence_no),
  CHECK ((provider_type = 'human' AND responder_id IS NOT NULL) OR (provider_type = 'ai' AND responder_id IS NULL)),
  CHECK ((rating IS NULL AND rated_at IS NULL) OR (rating IS NOT NULL AND rated_at IS NOT NULL))
);

CREATE OR REPLACE FUNCTION prevent_rating_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.rating IS NOT NULL AND (NEW.rating IS DISTINCT FROM OLD.rating OR NEW.rated_at IS DISTINCT FROM OLD.rated_at) THEN
    RAISE EXCEPTION 'responses.rating is immutable once set (response_id=%).', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_responses_rating_immutable
  BEFORE UPDATE ON responses
  FOR EACH ROW EXECUTE FUNCTION prevent_rating_mutation();

CREATE INDEX idx_responses_prompt_created ON responses(prompt_id, created_at ASC);
CREATE INDEX idx_responses_responder_created ON responses(responder_id, created_at DESC);

CREATE TABLE responder_tag_stats (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tag TEXT NOT NULL, -- '__global__' for overall responder reputation
  rated_count INTEGER NOT NULL DEFAULT 0 CHECK (rated_count >= 0),
  rating_sum INTEGER NOT NULL DEFAULT 0 CHECK (rating_sum >= 0),
  ewma_responsiveness DOUBLE PRECISION NOT NULL DEFAULT 0.5 CHECK (ewma_responsiveness >= 0.0 AND ewma_responsiveness <= 1.0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, tag)
);

-- ----------------------------------------------------------------------------
-- 3. EMP Double-Entry Economy, Controlled Mining, Escrows & Idempotency
-- ----------------------------------------------------------------------------

CREATE TABLE wallets (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  available_micro_emp BIGINT NOT NULL DEFAULT 0 CHECK (available_micro_emp >= 0),
  reserved_micro_emp BIGINT NOT NULL DEFAULT 0 CHECK (reserved_micro_emp >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Append-only double-entry ledger: SUM(delta_micro_emp) per tx_id MUST equal 0.
-- Physically enforced immutable via trg_ledger_entries_immutable below.
CREATE TABLE ledger_entries (
  id BIGSERIAL PRIMARY KEY,
  tx_id UUID NOT NULL,
  account_id TEXT NOT NULL, -- 'user:<uuid>', 'system:mint_pool', 'system:sink_burn'
  bucket TEXT NOT NULL DEFAULT 'available' CHECK (bucket IN ('available', 'reserved', 'system')),
  delta_micro_emp BIGINT NOT NULL CHECK (delta_micro_emp <> 0),
  entry_type TEXT NOT NULL CHECK (entry_type IN (
    'starter_grant',
    'controlled_mining',
    'bounty_reserve',
    'bounty_release',
    'bounty_refund',
    'direct_tip',
    'sink_priority',
    'sink_fanout',
    'sink_context',
    'sink_ttl'
  )),
  reference_type TEXT, -- 'prompt', 'response', 'bounty_escrow', 'signup'
  reference_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (account_id ~ '^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND bucket IN ('available', 'reserved')) OR
    (account_id IN ('system:mint_pool', 'system:sink_burn') AND bucket = 'system')
  )
);

CREATE INDEX idx_ledger_tx_id ON ledger_entries(tx_id);
CREATE INDEX idx_ledger_account_created ON ledger_entries(account_id, created_at DESC);

CREATE TABLE mining_awards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  response_id UUID NOT NULL UNIQUE REFERENCES responses(id) ON DELETE RESTRICT,
  prompt_id UUID NOT NULL REFERENCES prompts(id) ON DELETE RESTRICT,
  asker_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  responder_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  rating SMALLINT NOT NULL CHECK (rating IN (4, 5)),
  token_count INTEGER NOT NULL CHECK (token_count >= 1),
  supply_demand_factor NUMERIC(4, 3) NOT NULL CHECK (supply_demand_factor BETWEEN 0.500 AND 2.000),
  awarded_micro_emp BIGINT NOT NULL CHECK (awarded_micro_emp >= 0 AND awarded_micro_emp <= 50000000),
  cap_reason TEXT CHECK (cap_reason IS NULL OR cap_reason IN ('RESPONSE_CAP', 'USER_DAILY_CAP', 'GLOBAL_DAILY_CAP', 'PAIRWISE_CAP_REACHED', 'BURST_CAP_REACHED', 'NEW_ACCOUNT_CAP', 'MIN_SUBSTANCE_NOT_MET', 'RESPONDER_INACTIVE')),
  ledger_tx_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (asker_id <> responder_id),
  CHECK (
    (awarded_micro_emp > 0 AND ledger_tx_id IS NOT NULL) OR
    (awarded_micro_emp = 0 AND ledger_tx_id IS NULL AND cap_reason IS NOT NULL)
  )
);

CREATE INDEX idx_mining_responder_created ON mining_awards(responder_id, created_at DESC);
CREATE INDEX idx_mining_pair_created ON mining_awards(asker_id, responder_id, created_at DESC);
CREATE INDEX idx_mining_created ON mining_awards(created_at DESC);

-- Database-enforced immutability triggers for append-only economic tables
CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; % operations are strictly forbidden.', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TRIGGER trg_mining_awards_immutable
  BEFORE UPDATE OR DELETE ON mining_awards
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TABLE bounty_escrows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prompt_id UUID NOT NULL UNIQUE REFERENCES prompts(id) ON DELETE RESTRICT,
  asker_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  total_micro_emp BIGINT NOT NULL CHECK (total_micro_emp >= 1000000 AND total_micro_emp <= 500000000),
  released_micro_emp BIGINT NOT NULL DEFAULT 0 CHECK (released_micro_emp >= 0),
  refunded_micro_emp BIGINT NOT NULL DEFAULT 0 CHECK (refunded_micro_emp >= 0),
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'partially_released', 'released', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (released_micro_emp + refunded_micro_emp <= total_micro_emp),
  CHECK (
    (status = 'held' AND released_micro_emp = 0 AND refunded_micro_emp = 0) OR
    (status = 'partially_released' AND released_micro_emp > 0 AND released_micro_emp + refunded_micro_emp < total_micro_emp) OR
    (status = 'released' AND released_micro_emp = total_micro_emp AND refunded_micro_emp = 0) OR
    (status = 'refunded' AND refunded_micro_emp > 0 AND released_micro_emp + refunded_micro_emp = total_micro_emp)
  )
);

CREATE INDEX idx_bounty_escrows_asker_id ON bounty_escrows(asker_id);

-- Concurrent-safe Stripe-grade idempotency lock + response cache
CREATE TABLE idempotency_keys (
  idempotency_key UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  request_hash TEXT NOT NULL, -- SHA-256 hex of canonical request payload
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  response_status SMALLINT,
  response_body JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, idempotency_key),
  CHECK (
    (status = 'in_progress' AND response_status IS NULL AND response_body IS NULL) OR
    (status = 'completed' AND response_status IS NOT NULL AND response_body IS NOT NULL)
  )
);

CREATE INDEX idx_idempotency_expires ON idempotency_keys(expires_at);

-- ----------------------------------------------------------------------------
-- 4. Ordered Realtime Sync Feed & Ephemeral WebRTC Signaling
-- ----------------------------------------------------------------------------

CREATE TABLE user_events (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'prompt_assigned', 'response_created', 'wallet_updated', 'prompt_expired', 'rtc_signal'
  )),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_user_events_user_cursor ON user_events(user_id, id ASC);
CREATE INDEX idx_user_events_expires ON user_events(expires_at);

CREATE TABLE signaling_messages (
  id BIGSERIAL PRIMARY KEY,
  prompt_id UUID NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
  peer_session_id UUID NOT NULL,
  sender_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_alias TEXT NOT NULL,
  signal_type TEXT NOT NULL CHECK (signal_type IN ('offer', 'answer', 'ice_candidate', 'hangup')),
  media_capability TEXT NOT NULL CHECK (media_capability IN (
    'image_p2p', 'file_p2p', 'audio_clip_p2p', 'video_clip_p2p',
    'live_audio_call', 'live_video_call', 'screen_share'
  )),
  payload JSONB NOT NULL CHECK (octet_length(payload::text) <= 16384),
  delivered_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_signaling_target_undelivered ON signaling_messages(target_user_id, id ASC) WHERE delivered_at IS NULL;
CREATE INDEX idx_signaling_expires ON signaling_messages(expires_at);

-- ----------------------------------------------------------------------------
-- 5. Safety, Post-Report Moderation, Rate Limits, Feature Flags & Audit Logs
-- ----------------------------------------------------------------------------

CREATE TABLE blocks (
  block_ref UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  blocker_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE INDEX idx_blocks_blocked_id ON blocks(blocked_id);

CREATE TABLE reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  target_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  prompt_id UUID REFERENCES prompts(id) ON DELETE SET NULL,
  response_id UUID REFERENCES responses(id) ON DELETE SET NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'underage_user', 'illegal_content', 'harassment', 'spam_abuse', 'emp_farming', 'other'
  )),
  details TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 2000),
  content_snapshot TEXT, -- Snapshot of reported text at report time in case prompt expires before review
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved_action_taken', 'resolved_dismissed')),
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (status IN ('open', 'reviewing') AND resolved_at IS NULL) OR
    (status IN ('resolved_action_taken', 'resolved_dismissed') AND resolved_at IS NOT NULL)
  )
);

CREATE INDEX idx_reports_status_created ON reports(status, created_at ASC);

CREATE TABLE report_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/webp', 'image/png', 'application/json')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 2097152), -- Hard 2 MiB ceiling
  sha256_hex TEXT NOT NULL,
  payload BYTEA NOT NULL,
  purge_after TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_report_evidence_purge ON report_evidence(purge_after);

-- Redis-free PostgreSQL-native fixed-window rate limiter & subnet starter-grant tracker
CREATE TABLE rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY, -- e.g. 'rl:prompt:<user_id>:<window>' or 'rl:grant:<subnet_hash>:<day>'
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_rate_limit_expires ON rate_limit_buckets(expires_at);

CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TRIGGER trg_audit_logs_no_update
  BEFORE UPDATE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TABLE feature_flags (
  key TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  description TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE system_config (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 6. Initial Seed Data (Safe Defaults)
-- ----------------------------------------------------------------------------

INSERT INTO feature_flags (key, enabled, description) VALUES
  ('FF_MEDIA_IMAGE_P2P', FALSE, 'WebRTC DataChannel static image transfer'),
  ('FF_MEDIA_FILE_P2P', FALSE, 'WebRTC DataChannel generic file transfer'),
  ('FF_MEDIA_AUDIO_CLIP_P2P', FALSE, 'WebRTC DataChannel recorded voice clip transfer'),
  ('FF_MEDIA_VIDEO_CLIP_P2P', FALSE, 'WebRTC DataChannel recorded video clip transfer'),
  ('FF_MEDIA_LIVE_AUDIO_CALL', FALSE, 'WebRTC MediaStream realtime voice call'),
  ('FF_MEDIA_LIVE_VIDEO_CALL', FALSE, 'WebRTC MediaStream realtime video call'),
  ('FF_MEDIA_SCREEN_SHARE', FALSE, 'WebRTC MediaStream screen sharing'),
  ('FF_AI_INFERENCE_PROVIDERS', FALSE, 'Phase 2+ Heterogeneous AI/Hybrid inference providers'),
  ('FF_EMP_MUTATIONS_PAUSED', FALSE, 'Emergency circuit breaker pausing EMP ledger mutations'),
  ('FF_MAINTENANCE_READONLY', FALSE, 'Emergency circuit breaker pausing new prompt writes')
ON CONFLICT (key) DO NOTHING;

INSERT INTO system_config (key, value) VALUES
  ('emp_supply_demand_factor', '{"D": 1.0, "open_prompts_1h": 0, "active_responder_slots_1h": 0}'::jsonb),
  ('terms_current_version', '"2026-12-v1"'::jsonb),
  ('storage_watermark_state', '{"level": "normal", "used_bytes": 0}'::jsonb),
  ('gc_lease', '{"holder": null, "lease_until": "1970-01-01T00:00:00Z"}'::jsonb)
ON CONFLICT (key) DO NOTHING;
