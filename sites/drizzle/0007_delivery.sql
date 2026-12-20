CREATE INDEX IF NOT EXISTS responder_history ON responses(u,p,rating);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS active_assignments ON assignments(p,skip);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reverse_blocks ON blocks(v,u);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS queue_ceiling BEFORE INSERT ON prompts
WHEN (SELECT count(*) FROM prompts WHERE closed=0 AND expires>unixepoch())>=500
BEGIN SELECT raise(ABORT,'QUEUE_SATURATED'); END;
