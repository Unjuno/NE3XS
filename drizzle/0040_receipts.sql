DROP TRIGGER stream_assigned;
--> statement-breakpoint
CREATE TRIGGER stream_assigned AFTER INSERT ON assignments BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL,case when id<>NEW.u then 2 when not exists(select 1 from responses where p=NEW.p and u=NEW.u) then 3 else 0 end)) WHERE id IN (NEW.u,(SELECT u FROM prompts WHERE id=NEW.p));
END;
--> statement-breakpoint
DROP TRIGGER daily_answer;
--> statement-breakpoint
CREATE TRIGGER daily_answer AFTER INSERT ON responses BEGIN
 INSERT INTO daily_scratch(d,u) VALUES(date(NEW.at,'unixepoch','+9 hours'),NEW.u) ON CONFLICT DO NOTHING;
 UPDATE daily_scratch SET n=n+1,s=s+iif(NEW.at-t between 1 and 15,NEW.at-t,0),t=0 WHERE d=date(NEW.at,'unixepoch','+9 hours') AND u=NEW.u AND NOT EXISTS
 (SELECT 1 FROM responses WHERE p=NEW.p AND u=NEW.u AND id!=NEW.id AND at>=(NEW.at+32400)/86400*86400-32400);
 UPDATE owner_daily SET replies=replies+1 WHERE day_jst=date(NEW.at,'unixepoch','+9 hours');
 UPDATE owner_daily SET answered=answered+1,
 first_seconds=first_seconds+max(0,NEW.at-h.created),
 within_30s=within_30s+(NEW.at<=h.created+30),
 within_60s=within_60s+(NEW.at<=h.created+60)
 FROM prompts h WHERE h.id=NEW.p AND day_jst=date(h.created,'unixepoch','+9 hours')
 AND NOT EXISTS(SELECT 1 FROM responses WHERE p=NEW.p AND id!=NEW.id)
 AND h.created>=(SELECT v FROM config WHERE k='metrics_start');
END;
