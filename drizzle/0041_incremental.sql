CREATE TABLE emp_balance(account TEXT PRIMARY KEY, micro INTEGER NOT NULL CHECK(typeof(micro)='integer' AND (account='mint' OR micro>=0))) WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO emp_balance SELECT account,sum(delta_micro_emp) FROM ledger_entries GROUP BY account;
--> statement-breakpoint
DROP TRIGGER balance;
--> statement-breakpoint
CREATE TRIGGER balance BEFORE INSERT ON movements WHEN NEW.src!='mint' AND
 coalesce((SELECT micro FROM emp_balance WHERE account=NEW.src),0)<NEW.amount
 BEGIN SELECT raise(ABORT,'INSUFFICIENT_EMP'); END;
--> statement-breakpoint
CREATE TRIGGER emp_delta AFTER INSERT ON movements BEGIN
 INSERT INTO emp_balance SELECT 'mint',0 WHERE NEW.src='mint' ON CONFLICT DO NOTHING;
 UPDATE emp_balance SET micro=micro-NEW.amount WHERE account=NEW.src;
 INSERT INTO emp_balance VALUES(NEW.dst,NEW.amount) ON CONFLICT(account) DO UPDATE SET micro=micro+NEW.amount;
END;
--> statement-breakpoint
DROP VIEW wallets;
--> statement-breakpoint
CREATE VIEW wallets AS SELECT id user_id,
 coalesce((SELECT micro FROM emp_balance WHERE account=users.id),0) available_micro_emp,
 coalesce((SELECT sum(micro) FROM prompts JOIN emp_balance ON account='esc:'||prompts.id WHERE prompts.u=users.id),0) reserved_micro_emp FROM users;
--> statement-breakpoint
DROP TRIGGER routing_refresh_3;
--> statement-breakpoint
CREATE INDEX assignment_order88 ON assignments(u,at DESC);
--> statement-breakpoint
CREATE TRIGGER routing_refresh_3 AFTER INSERT ON responses BEGIN
 -- Only the first reply to a question increments answered. Preserve the
 -- assignment order (timestamp, rowid) used by routing_source, even on ties.
 UPDATE routing_stats SET rated=rated+(NEW.rating IS NOT NULL),
 total=total+coalesce(NEW.rating,0),answered=answered+1,
 signals=CASE WHEN pos<json_array_length(signals) THEN
 json_set(signals,'$['||pos||'][4]',coalesce(NEW.rating,3),
 '$['||pos||'][5]',length(NEW.body)<=140,'$['||pos||'][6]',NEW.at-started)
 ELSE signals END
 FROM (SELECT a.at started,(SELECT count(*) FROM (SELECT 1 FROM assignments b WHERE b.u=a.u AND
 (b.at>a.at OR (b.at=a.at AND b.rowid>a.rowid)) LIMIT 24)) pos
 FROM assignments a WHERE a.u=NEW.u AND a.p=NEW.p) WHERE u=NEW.u
 AND NOT EXISTS(SELECT 1 FROM responses WHERE p=NEW.p AND u=NEW.u AND rowid<>NEW.rowid);
 -- Multiple messages in a follow-up can change min time and max rating.
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u=NEW.u AND
 (NOT EXISTS(SELECT 1 FROM routing_stats WHERE u=NEW.u) OR
 EXISTS(SELECT 1 FROM responses WHERE p=NEW.p AND u=NEW.u AND rowid<>NEW.rowid))
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,
 received=excluded.received,answered=excluded.answered,signals=excluded.signals;
END;
