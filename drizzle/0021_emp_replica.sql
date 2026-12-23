CREATE TABLE emp_hosts(u TEXT PRIMARY KEY, seen INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE emp_heads(u TEXT PRIMARY KEY,seq INTEGER NOT NULL,digest TEXT NOT NULL,box TEXT NOT NULL,stamp INTEGER NOT NULL,boxHash TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE emp_copies(owner TEXT NOT NULL,host TEXT NOT NULL,slot TEXT UNIQUE NOT NULL,ack TEXT,PRIMARY KEY(owner,host),CHECK(owner<>host));
--> statement-breakpoint
CREATE INDEX emp_host_slots ON emp_copies(host);
