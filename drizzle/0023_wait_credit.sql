-- One non-renewable first-answer preference per waiting question.
CREATE TABLE wait_credit(
  p TEXT PRIMARY KEY REFERENCES prompts(id) ON DELETE CASCADE,
  earned INTEGER NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TRIGGER credit_waiter AFTER INSERT ON responses BEGIN
  DELETE FROM wait_credit WHERE p=NEW.p;
  INSERT OR IGNORE INTO wait_credit
    SELECT x.id,NEW.at FROM prompts x
    WHERE x.u=NEW.u AND x.kind='adaptive' AND x.closed=0
      AND x.created BETWEEN NEW.at-120 AND NEW.at AND x.expires>NEW.at
      AND EXISTS(SELECT 1 FROM users WHERE id=NEW.u AND active=1 AND mode='ask')
      AND EXISTS(SELECT 1 FROM prompts WHERE id=NEW.p AND u<>NEW.u AND kind='adaptive')
      AND EXISTS(SELECT 1 FROM assignments WHERE p=NEW.p AND u=NEW.u AND skip=0 AND at>=x.created)
      AND NOT EXISTS(SELECT 1 FROM responses WHERE p=x.id)
      AND NOT EXISTS(SELECT 1 FROM responses WHERE p=NEW.p AND u=NEW.u AND id<>NEW.id)
    ORDER BY x.created DESC,x.id LIMIT 1;
END;
