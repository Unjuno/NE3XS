-- Build the previous access path before removing its replacement.
CREATE INDEX active_users ON users(mode,seen);
--> statement-breakpoint
DROP INDEX answer_presence;
