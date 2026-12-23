DROP TRIGGER routing_refresh_3;
--> statement-breakpoint
DROP INDEX assignment_order88;
--> statement-breakpoint
CREATE TRIGGER routing_refresh_3 AFTER INSERT ON responses BEGIN
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u=NEW.u
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,received=excluded.received,answered=excluded.answered,signals=excluded.signals;
 END;
--> statement-breakpoint
DROP VIEW wallets;
--> statement-breakpoint
CREATE VIEW wallets AS SELECT id user_id,coalesce((SELECT sum(delta_micro_emp) FROM ledger_entries WHERE account=users.id),0) available_micro_emp,coalesce((SELECT sum(delta_micro_emp) FROM ledger_entries JOIN prompts ON account='esc:'||prompts.id WHERE prompts.u=users.id),0) reserved_micro_emp FROM users;
--> statement-breakpoint
DROP TRIGGER emp_delta;
--> statement-breakpoint
DROP TRIGGER balance;
--> statement-breakpoint
CREATE TRIGGER balance BEFORE INSERT ON movements WHEN NEW.src!='mint' AND coalesce((SELECT sum(delta_micro_emp) FROM ledger_entries WHERE account=NEW.src),0)<NEW.amount BEGIN SELECT raise(ABORT,'INSUFFICIENT_EMP'); END;
--> statement-breakpoint
DROP TABLE emp_balance;
