-- Only responder pools seek by heartbeat. All other presence lookups use
-- the actor key. Preserve the full set of responder timestamps, including
-- stale ones, so the 45-second cutoff stays a range seek at read time.
CREATE INDEX answer_presence ON users(seen) WHERE mode='answer';
--> statement-breakpoint
DROP INDEX active_users;
