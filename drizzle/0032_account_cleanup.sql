-- Restrict account closure and key maintenance to the affected owner.
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(u);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS challenges_owner ON challenges(u);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS seed_author ON dag_seed(author);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS scratch_owner ON daily_scratch(u);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS challenges_expiry ON challenges(expires);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS receipt_expiry ON idempotency_keys(at);
