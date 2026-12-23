-- One private invalidation counter per account. No copied text or extra event log.
-- Seen/heartbeat updates deliberately leave the revision unchanged.
ALTER TABLE users ADD COLUMN stream_rev INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TRIGGER stream_ask AFTER INSERT ON prompts BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id=NEW.u;
END;
--> statement-breakpoint
CREATE TRIGGER stream_close AFTER UPDATE OF closed,expires ON prompts BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id=NEW.u OR id IN(SELECT u FROM assignments WHERE p=NEW.id AND skip=0);
END;
--> statement-breakpoint
CREATE TRIGGER stream_assigned AFTER INSERT ON assignments BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
--> statement-breakpoint
CREATE TRIGGER stream_skipped AFTER UPDATE OF skip ON assignments BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
--> statement-breakpoint
CREATE TRIGGER stream_reply AFTER INSERT ON responses BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id=(SELECT u FROM prompts WHERE id=NEW.p) OR id IN(SELECT u FROM assignments WHERE p=NEW.p AND skip=0);
END;
--> statement-breakpoint
CREATE TRIGGER stream_rating AFTER UPDATE OF rating ON responses BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
--> statement-breakpoint
CREATE TRIGGER stream_block AFTER INSERT ON blocks BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id IN (NEW.u,NEW.v);
END;
--> statement-breakpoint
CREATE TRIGGER stream_unblock AFTER DELETE ON blocks BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id IN (OLD.u,OLD.v);
END;
--> statement-breakpoint
CREATE TRIGGER stream_money AFTER INSERT ON movements BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id IN (NEW.src,NEW.dst,NEW.issuer)
 OR id IN(SELECT u FROM assignments WHERE p=NEW.p AND skip=0 AND NEW.kind IN ('reserve','release','refund'));
END;
--> statement-breakpoint
CREATE TRIGGER stream_key_added AFTER INSERT ON keys BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id=NEW.u;
END;
--> statement-breakpoint
CREATE TRIGGER stream_key_removed AFTER DELETE ON keys BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id=OLD.u;
END;
--> statement-breakpoint
CREATE TRIGGER stream_erase AFTER UPDATE OF active ON users WHEN NEW.active=0 BEGIN
 -- An erased author's text may be referenced in a later conversation.
 INSERT INTO config(k,v) VALUES('erasure_epoch',1) ON CONFLICT(k) DO UPDATE SET v=v+1;
END;
--> statement-breakpoint
CREATE INDEX inbox_recent ON assignments(u,at);
