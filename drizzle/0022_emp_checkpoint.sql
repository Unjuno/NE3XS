CREATE INDEX emp_src_cursor ON movements(src);
--> statement-breakpoint
CREATE INDEX emp_dst_cursor ON movements(dst);
--> statement-breakpoint
CREATE TABLE emp_segments(u TEXT NOT NULL, upto INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(u,upto));
--> statement-breakpoint
ALTER TABLE emp_heads ADD COLUMN cursor_id INTEGER;
--> statement-breakpoint
ALTER TABLE emp_heads ADD COLUMN raw_hash TEXT;
--> statement-breakpoint
ALTER TABLE emp_heads ADD COLUMN audited INTEGER;
--> statement-breakpoint
CREATE TRIGGER emp_forget AFTER DELETE ON emp_heads BEGIN DELETE FROM emp_segments WHERE u=OLD.u; END;
