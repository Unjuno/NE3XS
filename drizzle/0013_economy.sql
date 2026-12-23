CREATE TABLE request_meter(month TEXT PRIMARY KEY, hits INTEGER NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE market(id INTEGER PRIMARY KEY, sampled INTEGER NOT NULL, fee INTEGER NOT NULL, factor REAL NOT NULL);
--> statement-breakpoint
CREATE INDEX mine_prompt ON movements(p) WHERE kind='mine';
--> statement-breakpoint
DROP INDEX by_prompt;
--> statement-breakpoint
DROP TRIGGER queue_ceiling;
--> statement-breakpoint
CREATE TRIGGER queue_ceiling BEFORE INSERT ON prompts
WHEN (SELECT count(*) FROM prompts WHERE closed=0 AND expires>unixepoch() AND (kind!='adaptive' OR NOT EXISTS(SELECT 1 FROM responses WHERE p=prompts.id)))>=500
BEGIN SELECT raise(ABORT,'QUEUE_SATURATED'); END;
--> statement-breakpoint
ALTER TABLE peer_links ADD COLUMN delivery_fee INTEGER NOT NULL DEFAULT 0 CHECK(delivery_fee BETWEEN 0 AND 2);
--> statement-breakpoint
CREATE TRIGGER delivery_charge AFTER UPDATE OF phase ON peer_links
WHEN NEW.phase='verified' AND OLD.phase='https_stream' AND OLD.delivery_fee>0
BEGIN
 INSERT INTO movements VALUES(NEW.id,NEW.src,'sink',OLD.delivery_fee*1000000,'utility',NULL,NEW.r,unixepoch(),NEW.src);
END;
--> statement-breakpoint
CREATE INDEX market_volume ON prompts(created);
