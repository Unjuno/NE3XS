INSERT INTO config(k,v) VALUES('market_epoch',lower(hex(randomblob(16))));
--> statement-breakpoint
CREATE TRIGGER market_users_insert AFTER INSERT ON users BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_users_delete AFTER DELETE ON users BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_users_update AFTER UPDATE OF active,mode,cap,lang,seen ON users WHEN OLD.active IS NOT NEW.active OR OLD.mode IS NOT NEW.mode OR OLD.cap IS NOT NEW.cap OR OLD.lang IS NOT NEW.lang OR
    (NEW.mode='answer' AND (OLD.seen>=unixepoch()-45) IS NOT (NEW.seen>=unixepoch()-45)) BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_prompts_insert AFTER INSERT ON prompts BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_prompts_delete AFTER DELETE ON prompts BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_prompts_update AFTER UPDATE OF closed,expires,kind,lang,context ON prompts BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_assignments_insert AFTER INSERT ON assignments BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_assignments_delete AFTER DELETE ON assignments BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_assignments_update AFTER UPDATE OF skip ON assignments BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_responses_insert AFTER INSERT ON responses BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
CREATE TRIGGER market_responses_delete AFTER DELETE ON responses BEGIN
 UPDATE config SET v=lower(hex(randomblob(16))) WHERE k='market_epoch';
END;
--> statement-breakpoint
DROP TRIGGER stream_money;
--> statement-breakpoint
CREATE TRIGGER stream_money AFTER INSERT ON movements BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL,NEW.kind='view_reward')) WHERE id IN (NEW.src,NEW.dst,NEW.issuer)
 OR id IN(SELECT u FROM assignments WHERE p=NEW.p AND skip=0 AND NEW.kind IN ('reserve','release','refund'));
END;

--> statement-breakpoint
DROP TRIGGER stream_ask;
--> statement-breakpoint
CREATE TRIGGER stream_ask AFTER INSERT ON prompts BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.id,NULL,2)) WHERE id=NEW.u;
END;

--> statement-breakpoint
DROP TRIGGER stream_assigned;
--> statement-breakpoint
CREATE TRIGGER stream_assigned AFTER INSERT ON assignments BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL,case when id<>NEW.u then 2 else 0 end)) WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
