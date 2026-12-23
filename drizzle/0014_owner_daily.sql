-- Sites control plane only. No application read route. Dates in Japan.
CREATE TABLE owner_daily(
 day_jst TEXT PRIMARY KEY,
 participation_pct REAL GENERATED ALWAYS AS (round(100.0*responders/nullif(dau,0),1)) VIRTUAL,
 avg_minutes REAL GENERATED ALWAYS AS (round(seconds/60.0/nullif(responders,0),2)) VIRTUAL,
 dau INTEGER DEFAULT 0, responders INTEGER DEFAULT 0, two_plus INTEGER DEFAULT 0, three_plus INTEGER DEFAULT 0,
 questions INTEGER DEFAULT 0, within_30s INTEGER DEFAULT 0, within_60s INTEGER DEFAULT 0,
 unanswered INTEGER GENERATED ALWAYS AS (questions-answered) VIRTUAL,
 avg_first_s REAL GENERATED ALWAYS AS (round(first_seconds*1.0/nullif(answered,0),1)) VIRTUAL,
 answered INTEGER DEFAULT 0, first_seconds INTEGER DEFAULT 0, seconds INTEGER DEFAULT 0,
 replies INTEGER DEFAULT 0
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE daily_scratch(d TEXT,u TEXT,n INTEGER DEFAULT 0,t INTEGER DEFAULT 0,s INTEGER DEFAULT 0,PRIMARY KEY(d,u)) WITHOUT ROWID;
--> statement-breakpoint
CREATE TRIGGER daily_join AFTER INSERT ON daily_scratch BEGIN
 INSERT INTO owner_daily(day_jst,dau) VALUES(NEW.d,1) ON CONFLICT(day_jst) DO UPDATE SET dau=dau+1;
END;
--> statement-breakpoint
CREATE TRIGGER daily_active AFTER UPDATE OF seen ON users WHEN NEW.seen>0 AND
 (OLD.seen=0 OR OLD.seen<=(SELECT v FROM config WHERE k='metrics_start') OR (OLD.seen+32400)/86400!=(NEW.seen+32400)/86400)
BEGIN
 INSERT INTO daily_scratch(d,u) VALUES(date(NEW.seen,'unixepoch','+9 hours'),NEW.id) ON CONFLICT DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER daily_question AFTER INSERT ON prompts BEGIN
 INSERT INTO daily_scratch(d,u) VALUES(date(NEW.created,'unixepoch','+9 hours'),NEW.u) ON CONFLICT DO NOTHING;
 UPDATE owner_daily SET questions=questions+1 WHERE day_jst=date(NEW.created,'unixepoch','+9 hours');
END;
--> statement-breakpoint
CREATE TRIGGER daily_engagement AFTER UPDATE ON daily_scratch WHEN NEW.n>0 BEGIN
 UPDATE owner_daily SET responders=responders+(OLD.n=0),two_plus=two_plus+(NEW.n=2 AND OLD.n=1),
 three_plus=three_plus+(NEW.n=3 AND OLD.n=2),seconds=seconds+NEW.s-iif(OLD.n=0,0,OLD.s)
 WHERE day_jst=NEW.d;
END;
--> statement-breakpoint
CREATE TRIGGER daily_answer AFTER INSERT ON responses BEGIN
 INSERT INTO daily_scratch(d,u) VALUES(date(NEW.at,'unixepoch','+9 hours'),NEW.u) ON CONFLICT DO NOTHING;
 UPDATE daily_scratch SET n=n+1,s=s+iif(NEW.at-t between 1 and 15,NEW.at-t,0),t=0 WHERE d=date(NEW.at,'unixepoch','+9 hours') AND u=NEW.u AND NOT EXISTS
 (SELECT 1 FROM responses WHERE p=NEW.p AND u=NEW.u AND id!=NEW.id AND at>=(NEW.at+32400)/86400*86400-32400);
 UPDATE owner_daily SET replies=replies+1 WHERE day_jst=date(NEW.at,'unixepoch','+9 hours');
 UPDATE owner_daily SET answered=answered+1,
 first_seconds=first_seconds+max(0,NEW.at-(SELECT created FROM prompts WHERE id=NEW.p)),
 within_30s=within_30s+(NEW.at<=(SELECT created+30 FROM prompts WHERE id=NEW.p)),
 within_60s=within_60s+(NEW.at<=(SELECT created+60 FROM prompts WHERE id=NEW.p))
 WHERE day_jst=(SELECT date(created,'unixepoch','+9 hours') FROM prompts WHERE id=NEW.p)
 AND NOT EXISTS(SELECT 1 FROM responses WHERE p=NEW.p AND id!=NEW.id)
 AND EXISTS(SELECT 1 FROM prompts WHERE id=NEW.p AND created>=(SELECT v FROM config WHERE k='metrics_start'));
END;
--> statement-breakpoint
INSERT INTO config(k,v) VALUES('metrics_start',unixepoch());
