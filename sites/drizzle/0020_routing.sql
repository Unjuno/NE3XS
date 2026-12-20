-- Live portion only. Slots, blocks, eligibility and deadlines always use authoritative rows.
CREATE TABLE routing_stats(u TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, rated INTEGER,total INTEGER,received INTEGER,answered INTEGER,signals TEXT) WITHOUT ROWID;
--> statement-breakpoint
CREATE VIEW routing_source AS SELECT users.id u,
 (select count(rating) from responses where u=users.id) rated,
 coalesce((select sum(rating) from responses where u=users.id),0) total,
 (select count(*) from assignments where u=users.id) received,
 (select count(distinct p) from responses where u=users.id) answered,
 (select json_group_array(json_array(tag,lang,brief,skip,stars,shortReply,delay,age)) from (
 select h.tag,h.lang,length(h.body)<=140 brief,a.skip,
 (select coalesce(max(coalesce(r.rating,3)),0) from responses r where r.u=a.u and r.p=a.p) stars,
 (select length(body)<=140 from responses r where r.u=a.u and r.p=a.p order by rowid limit 1) shortReply,
 (select min(at)-a.at from responses r where r.u=a.u and r.p=a.p) delay,a.at age
 from assignments a join prompts h on h.id=a.p
 where a.u=users.id order by a.at desc,a.rowid desc limit 24)) signals FROM users where active=1;
--> statement-breakpoint
INSERT INTO routing_stats SELECT * FROM routing_source WHERE received>0;
--> statement-breakpoint
-- Only one new pending signal. Preserve timestamp/rowid order even for a late commit.
CREATE TRIGGER routing_refresh_0 AFTER INSERT ON assignments BEGIN
 INSERT INTO routing_stats
 SELECT NEW.u,0,0,1,0,json_array(json_array(tag,lang,length(body)<=140,NEW.skip,0,null,null,NEW.at))
 FROM prompts WHERE id=NEW.p AND EXISTS(SELECT 1 FROM users WHERE id=NEW.u AND active=1)
 ON CONFLICT(u) DO UPDATE SET received=received+1,signals=(
   SELECT json_group_array(json(item)) FROM (
     SELECT item FROM (
       SELECT value item,key seq FROM json_each(routing_stats.signals)
       UNION ALL SELECT json_extract(excluded.signals,'$[0]'),-1
     ) ORDER BY json_extract(item,'$[7]') DESC,seq LIMIT 24
   )
 );
 END;
--> statement-breakpoint
CREATE TRIGGER routing_refresh_1 AFTER UPDATE OF skip ON assignments BEGIN
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u=NEW.u
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,received=excluded.received,answered=excluded.answered,signals=excluded.signals;
 END;
--> statement-breakpoint
CREATE TRIGGER routing_refresh_2 AFTER DELETE ON assignments BEGIN
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u=OLD.u
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,received=excluded.received,answered=excluded.answered,signals=excluded.signals;
 END;
--> statement-breakpoint
CREATE TRIGGER routing_refresh_3 AFTER INSERT ON responses BEGIN
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u=NEW.u
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,received=excluded.received,answered=excluded.answered,signals=excluded.signals;
 END;
--> statement-breakpoint
CREATE TRIGGER routing_refresh_4 AFTER UPDATE OF rating,body ON responses BEGIN
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u=NEW.u
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,received=excluded.received,answered=excluded.answered,signals=excluded.signals;
 END;
--> statement-breakpoint
CREATE TRIGGER routing_refresh_5 AFTER DELETE ON responses BEGIN
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u=OLD.u
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,received=excluded.received,answered=excluded.answered,signals=excluded.signals;
 END;
--> statement-breakpoint
CREATE TRIGGER routing_clear AFTER UPDATE OF active ON users WHEN NEW.active=0 BEGIN
 DELETE FROM routing_stats WHERE u=NEW.id;
 END;
--> statement-breakpoint
CREATE TRIGGER routing_redact AFTER UPDATE OF tag,body ON prompts BEGIN
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u IN (SELECT u FROM assignments WHERE p=NEW.id)
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,received=excluded.received,answered=excluded.answered,signals=excluded.signals;
 END;
