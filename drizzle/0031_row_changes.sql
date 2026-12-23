-- Keep IDs only, in the existing revision update. Other revisions force a full read.
ALTER TABLE users ADD COLUMN sync_changes TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
DROP TRIGGER stream_ask;
--> statement-breakpoint
CREATE TRIGGER stream_ask AFTER INSERT ON prompts BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.id,NULL)) WHERE id=NEW.u;
END;
--> statement-breakpoint
DROP TRIGGER stream_close;
--> statement-breakpoint
CREATE TRIGGER stream_close AFTER UPDATE OF closed,expires ON prompts BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.id,NULL)) WHERE id=NEW.u OR id IN(SELECT u FROM assignments WHERE p=NEW.id AND skip=0);
END;
--> statement-breakpoint
DROP TRIGGER stream_assigned;
--> statement-breakpoint
CREATE TRIGGER stream_assigned AFTER INSERT ON assignments BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL)) WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
--> statement-breakpoint
DROP TRIGGER stream_skipped;
--> statement-breakpoint
CREATE TRIGGER stream_skipped AFTER UPDATE OF skip ON assignments BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL)) WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
--> statement-breakpoint
DROP TRIGGER stream_reply;
--> statement-breakpoint
CREATE TRIGGER stream_reply AFTER INSERT ON responses BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NEW.id)) WHERE id=(SELECT u FROM prompts WHERE id=NEW.p) OR id IN(SELECT u FROM assignments WHERE p=NEW.p AND skip=0);
END;
--> statement-breakpoint
DROP TRIGGER stream_rating;
--> statement-breakpoint
CREATE TRIGGER stream_rating AFTER UPDATE OF rating ON responses BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NEW.id)) WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
--> statement-breakpoint
DROP TRIGGER stream_money;
--> statement-breakpoint
CREATE TRIGGER stream_money AFTER INSERT ON movements BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL)) WHERE id IN (NEW.src,NEW.dst,NEW.issuer)
 OR id IN(SELECT u FROM assignments WHERE p=NEW.p AND skip=0 AND NEW.kind IN ('reserve','release','refund'));
END;
