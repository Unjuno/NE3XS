CREATE TABLE opinion_queue(p TEXT PRIMARY KEY REFERENCES prompts(id) ON DELETE CASCADE, requested INTEGER NOT NULL, recipient TEXT, deadline INTEGER);
--> statement-breakpoint
CREATE INDEX opinion_fifo ON opinion_queue(recipient,requested);
--> statement-breakpoint
CREATE TRIGGER opinion_claim AFTER INSERT ON assignments BEGIN
 UPDATE opinion_queue SET recipient=new.u,deadline=new.at+300 WHERE p=new.p AND recipient IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER opinion_retry AFTER UPDATE OF skip ON assignments WHEN new.skip=1 BEGIN
 UPDATE opinion_queue SET recipient=NULL,deadline=NULL WHERE p=new.p AND recipient=new.u;
END;
--> statement-breakpoint
CREATE TRIGGER opinion_done AFTER INSERT ON responses BEGIN
 DELETE FROM opinion_queue WHERE p=new.p AND recipient=new.u;
END;
--> statement-breakpoint
CREATE TRIGGER opinion_stop AFTER UPDATE OF closed ON prompts WHEN new.closed=1 BEGIN
 DELETE FROM opinion_queue WHERE p=new.id;
END;
--> statement-breakpoint
CREATE TRIGGER opinion_notify AFTER INSERT ON opinion_queue BEGIN
 UPDATE users SET stream_rev=stream_rev+1 WHERE id=(SELECT u FROM prompts WHERE id=new.p);
END;
