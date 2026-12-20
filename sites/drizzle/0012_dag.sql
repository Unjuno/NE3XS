CREATE TABLE dag_paths(child TEXT PRIMARY KEY REFERENCES prompts(id) ON DELETE CASCADE,refs TEXT NOT NULL,visible TEXT NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE dag_seed(id TEXT PRIMARY KEY,q TEXT NOT NULL,a TEXT NOT NULL,author TEXT NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE storage_checks(k INTEGER PRIMARY KEY, measured INTEGER NOT NULL, bytes INTEGER, level INTEGER);
--> statement-breakpoint
CREATE INDEX dag_expiry ON prompts(expires);
--> statement-breakpoint
CREATE TABLE retired_stats(u TEXT PRIMARY KEY REFERENCES users(id),rated INTEGER,total INTEGER,received INTEGER,answered INTEGER) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE retirement(p TEXT PRIMARY KEY) WITHOUT ROWID;
