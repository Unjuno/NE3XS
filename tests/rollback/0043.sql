DROP INDEX assignment_feed95;
--> statement-breakpoint
CREATE INDEX inbox ON assignments(u,skip);
--> statement-breakpoint
CREATE INDEX active_assignments ON assignments(p,skip);
--> statement-breakpoint
CREATE INDEX assignment_order88 ON assignments(u,at DESC);
--> statement-breakpoint
DROP TRIGGER stream_reply;
--> statement-breakpoint
CREATE TRIGGER stream_reply AFTER INSERT ON responses BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NEW.id)) WHERE id=(SELECT u FROM prompts WHERE id=NEW.p) OR id IN(SELECT u FROM assignments WHERE p=NEW.p AND skip=0);
END;
--> statement-breakpoint
DROP INDEX device_keys;
--> statement-breakpoint
CREATE INDEX device_keys ON keys(u);
