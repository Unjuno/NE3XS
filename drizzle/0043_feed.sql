DROP INDEX active_assignments;
--> statement-breakpoint
DROP INDEX inbox;
--> statement-breakpoint
DROP INDEX assignment_order88;
--> statement-breakpoint
CREATE INDEX assignment_feed95 ON assignments(u,at DESC,skip,p);
--> statement-breakpoint
-- Other assignees only see prompt coverage, never the other person's response.
-- Marker 3 invalidates the prompt alone, just as on a new assignment.
DROP TRIGGER stream_reply;
--> statement-breakpoint
CREATE TRIGGER stream_reply AFTER INSERT ON responses BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json(iif(id=NEW.u OR id=(SELECT u FROM prompts WHERE id=NEW.p),json_array(stream_rev+1,NEW.p,NEW.id),json_array(stream_rev+1,NEW.p,NULL,3)))) WHERE id=(SELECT u FROM prompts WHERE id=NEW.p) OR id IN(
   SELECT a.u FROM assignments a WHERE a.p=NEW.p AND a.skip=0 AND
   (a.u=NEW.u OR NOT EXISTS(SELECT 1 FROM responses r WHERE r.p=NEW.p AND r.u=a.u))
 );
END;
--> statement-breakpoint
DROP INDEX device_keys;
--> statement-breakpoint
CREATE INDEX device_keys ON keys(u,id);
