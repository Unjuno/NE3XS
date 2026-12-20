CREATE TABLE support(id TEXT PRIMARY KEY, receipt TEXT NOT NULL UNIQUE, body TEXT NOT NULL, at INTEGER NOT NULL, reply TEXT, answered INTEGER);
--> statement-breakpoint
CREATE INDEX support_queue ON support(answered,at);
--> statement-breakpoint
CREATE TABLE review_sessions(sid TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, until_ts INTEGER NOT NULL);
