-- A transactional index of adaptive questions still awaiting a first recipient.
-- It never grants access. Recheck the authoritative rows at selection and delivery.
CREATE TABLE waiting_first(
  pending TEXT PRIMARY KEY REFERENCES prompts(id) ON DELETE CASCADE,
  until_ts INTEGER NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX first_expiry ON waiting_first(until_ts);
--> statement-breakpoint
CREATE TRIGGER first_created AFTER INSERT ON prompts
WHEN NEW.kind='adaptive' AND NEW.closed=0 AND NEW.expires>unixepoch()
BEGIN
  INSERT INTO waiting_first VALUES(NEW.id,NEW.expires);
END;
--> statement-breakpoint
CREATE TRIGGER first_offered AFTER INSERT ON assignments WHEN NEW.skip=0
BEGIN
  DELETE FROM waiting_first WHERE pending=NEW.p;
END;
--> statement-breakpoint
CREATE TRIGGER first_skipped AFTER UPDATE OF skip ON assignments WHEN OLD.skip<>NEW.skip
BEGIN
  DELETE FROM waiting_first WHERE pending=NEW.p;
  INSERT INTO waiting_first SELECT id,expires FROM prompts
    WHERE id=NEW.p AND kind='adaptive' AND closed=0 AND expires>unixepoch()
    AND NOT EXISTS(SELECT 1 FROM assignments WHERE p=NEW.p AND skip=0)
    AND NOT EXISTS(SELECT 1 FROM responses WHERE p=NEW.p);
END;
--> statement-breakpoint
CREATE TRIGGER first_changed AFTER UPDATE OF closed,expires ON prompts
BEGIN
  DELETE FROM waiting_first WHERE pending=NEW.id;
  INSERT INTO waiting_first SELECT NEW.id,NEW.expires
    WHERE NEW.kind='adaptive' AND NEW.closed=0 AND NEW.expires>unixepoch()
    AND NOT EXISTS(SELECT 1 FROM assignments WHERE p=NEW.id AND skip=0)
    AND NOT EXISTS(SELECT 1 FROM responses WHERE p=NEW.id);
END;
--> statement-breakpoint
INSERT OR IGNORE INTO waiting_first
  SELECT id,expires FROM prompts
  WHERE kind='adaptive' AND closed=0 AND expires>unixepoch()
  AND NOT EXISTS(SELECT 1 FROM assignments WHERE p=prompts.id AND skip=0)
  AND NOT EXISTS(SELECT 1 FROM responses WHERE p=prompts.id);
