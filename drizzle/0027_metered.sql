-- Explicit opt-in only. Historical prepaid questions are never rebilled.
CREATE TABLE metered_extra(p TEXT PRIMARY KEY REFERENCES prompts(id) ON DELETE CASCADE) WITHOUT ROWID;
--> statement-breakpoint
CREATE UNIQUE INDEX one_extra_debit ON movements(r) WHERE kind='utility' AND r IS NOT NULL;
