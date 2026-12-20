CREATE TABLE branches(child TEXT PRIMARY KEY REFERENCES prompts(id),parent TEXT NOT NULL,author TEXT NOT NULL REFERENCES users(id));
--> statement-breakpoint
CREATE INDEX branch_history ON branches(author,parent);
--> statement-breakpoint
CREATE INDEX user_authored ON prompts(u,created);
--> statement-breakpoint
CREATE INDEX event_time ON user_events(at);
--> statement-breakpoint
CREATE INDEX limit_expiry ON limits(expires);
