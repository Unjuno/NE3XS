DROP INDEX inbox_recent;
--> statement-breakpoint
CREATE TABLE next_limits(k TEXT PRIMARY KEY,n INTEGER,expires INTEGER) WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO next_limits SELECT * FROM limits;
--> statement-breakpoint
DROP TABLE limits;
--> statement-breakpoint
ALTER TABLE next_limits RENAME TO limits;
--> statement-breakpoint
CREATE INDEX limit_expiry ON limits(expires);
--> statement-breakpoint
CREATE TABLE next_idempotency_keys(u TEXT,k TEXT,h TEXT,result TEXT,at INTEGER,PRIMARY KEY(u,k)) WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO next_idempotency_keys SELECT * FROM idempotency_keys;
--> statement-breakpoint
DROP TABLE idempotency_keys;
--> statement-breakpoint
ALTER TABLE next_idempotency_keys RENAME TO idempotency_keys;
--> statement-breakpoint
CREATE INDEX receipt_expiry ON idempotency_keys(at);
--> statement-breakpoint
DROP INDEX by_src;
--> statement-breakpoint
CREATE INDEX by_src ON movements(src,at) WHERE src!='mint';
--> statement-breakpoint
DROP TRIGGER stream_money;
--> statement-breakpoint
CREATE TRIGGER stream_money AFTER INSERT ON movements BEGIN
 UPDATE users SET stream_rev=stream_rev+1,
 sync_changes=json_insert(CASE WHEN json_array_length(sync_changes)>=12 THEN json_remove(sync_changes,'$[0]') ELSE sync_changes END,
 '$[#]',json_array(stream_rev+1,NEW.p,NULL,NEW.kind='view_reward')) WHERE id IN (NEW.src,NEW.dst,CASE WHEN NEW.kind='view_reward' THEN NULL ELSE NEW.issuer END)
 OR id IN(SELECT u FROM assignments WHERE p=NEW.p AND skip=0 AND NEW.kind IN ('reserve','release','refund'));
END;
