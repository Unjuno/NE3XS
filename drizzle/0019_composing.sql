-- A bounded ephemeral signal, never the draft. No routing authority.
CREATE TABLE composing(p TEXT PRIMARY KEY REFERENCES prompts(id) ON DELETE CASCADE, u TEXT NOT NULL, started INTEGER NOT NULL, until_ts INTEGER NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX composing_expiry ON composing(until_ts);
