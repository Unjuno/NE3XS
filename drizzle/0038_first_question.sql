-- Keep only the fact of first use, even when the prompt is closed or removed.
CREATE TABLE first_question(u TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE) WITHOUT ROWID;
--> statement-breakpoint
CREATE TRIGGER retain_first_question BEFORE DELETE ON prompts WHEN EXISTS(SELECT 1 FROM users WHERE id=OLD.u) BEGIN INSERT OR IGNORE INTO first_question VALUES(OLD.u); END;
--> statement-breakpoint
CREATE TRIGGER remember_question AFTER INSERT ON prompts BEGIN
 INSERT OR IGNORE INTO first_question VALUES(NEW.u);
END;
--> statement-breakpoint
CREATE UNIQUE INDEX once_question_payment ON movements(p) WHERE kind='question';
