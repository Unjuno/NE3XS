DROP TRIGGER market_users_insert;
--> statement-breakpoint
DROP TRIGGER market_users_delete;
--> statement-breakpoint
DROP TRIGGER market_users_update;
--> statement-breakpoint
DROP TRIGGER market_prompts_insert;
--> statement-breakpoint
DROP TRIGGER market_prompts_delete;
--> statement-breakpoint
DROP TRIGGER market_prompts_update;
--> statement-breakpoint
DROP TRIGGER market_assignments_insert;
--> statement-breakpoint
DROP TRIGGER market_assignments_delete;
--> statement-breakpoint
DROP TRIGGER market_assignments_update;
--> statement-breakpoint
DROP TRIGGER market_responses_insert;
--> statement-breakpoint
DROP TRIGGER market_responses_delete;
--> statement-breakpoint
DELETE FROM config WHERE k='market_epoch';
--> statement-breakpoint
DROP TRIGGER stream_money;
--> statement-breakpoint
CREATE TRIGGER stream_money AFTER INSERT ON movements BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL)) WHERE id IN (NEW.src,NEW.dst,NEW.issuer)
 OR id IN(SELECT u FROM assignments WHERE p=NEW.p AND skip=0 AND NEW.kind IN ('reserve','release','refund'));
END;

--> statement-breakpoint
DROP TRIGGER stream_ask;
--> statement-breakpoint
CREATE TRIGGER stream_ask AFTER INSERT ON prompts BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.id,NULL)) WHERE id=NEW.u;
END;

--> statement-breakpoint
DROP TRIGGER stream_assigned;
--> statement-breakpoint
CREATE TRIGGER stream_assigned AFTER INSERT ON assignments BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL)) WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
