CREATE UNIQUE INDEX once_view_reward ON movements(r) WHERE kind='view_reward';
--> statement-breakpoint
CREATE TRIGGER start_view_awards AFTER INSERT ON responses
 WHEN NOT EXISTS(SELECT 1 FROM config WHERE k='view_from')
 BEGIN INSERT OR IGNORE INTO config(k,v) VALUES('view_from',NEW.at); END;
