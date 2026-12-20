CREATE TABLE users(id TEXT PRIMARY KEY,created INTEGER NOT NULL,age INTEGER CHECK(age=1) NOT NULL,mode TEXT DEFAULT 'ask',lang TEXT DEFAULT 'ja',tags TEXT DEFAULT '',cap INTEGER DEFAULT 3,seen INTEGER DEFAULT 0,role TEXT DEFAULT 'user',active INTEGER DEFAULT 1,net TEXT);
--> statement-breakpoint
CREATE TABLE keys(id TEXT PRIMARY KEY,u TEXT REFERENCES users(id),pub TEXT,counter INTEGER);
--> statement-breakpoint
CREATE TABLE challenges(id TEXT PRIMARY KEY,u TEXT,kind TEXT,value TEXT,age_confirmed INTEGER CHECK(age_confirmed=1),expires INTEGER);
--> statement-breakpoint
CREATE TABLE sessions(id TEXT PRIMARY KEY,u TEXT REFERENCES users(id),expires INTEGER);
--> statement-breakpoint
CREATE TABLE limits(k TEXT PRIMARY KEY,n INTEGER,expires INTEGER);
--> statement-breakpoint
CREATE TABLE config(k TEXT PRIMARY KEY,v REAL);
--> statement-breakpoint
CREATE TABLE secrets(k TEXT PRIMARY KEY,v TEXT);
--> statement-breakpoint
CREATE TABLE prompts(id TEXT PRIMARY KEY,u TEXT REFERENCES users(id),body TEXT,context TEXT,lang TEXT,tag TEXT,kind TEXT,n INTEGER,priority INTEGER,created INTEGER,expires INTEGER,closed INTEGER DEFAULT 0);
--> statement-breakpoint
CREATE TABLE assignments(p TEXT REFERENCES prompts(id),u TEXT REFERENCES users(id),alias TEXT,at INTEGER,skip INTEGER DEFAULT 0,PRIMARY KEY(p,u),UNIQUE(p,alias));
--> statement-breakpoint
CREATE TABLE responses(id TEXT PRIMARY KEY,p TEXT,u TEXT,body TEXT,at INTEGER,rating INTEGER CHECK(rating BETWEEN 1 AND 5),ask INTEGER,FOREIGN KEY(p,u) REFERENCES assignments(p,u));
--> statement-breakpoint
CREATE TABLE blocks(u TEXT,v TEXT,PRIMARY KEY(u,v));
--> statement-breakpoint
CREATE TABLE reports(id TEXT PRIMARY KEY,u TEXT,v TEXT,reason TEXT,snapshot TEXT,at INTEGER,done INTEGER DEFAULT 0);
--> statement-breakpoint
CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,ref TEXT,at INTEGER);
--> statement-breakpoint
CREATE TABLE idempotency_keys(u TEXT,k TEXT,h TEXT,result TEXT,at INTEGER,PRIMARY KEY(u,k));
--> statement-breakpoint
CREATE TABLE guards(id INTEGER PRIMARY KEY,ok INTEGER NOT NULL CHECK(ok=1));
--> statement-breakpoint
CREATE TABLE movements(id TEXT PRIMARY KEY,src TEXT NOT NULL,dst TEXT NOT NULL,amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount>0),kind TEXT NOT NULL,p TEXT,r TEXT,at INTEGER NOT NULL,issuer TEXT,CHECK(src<>dst),CHECK(kind!='mine' OR (amount<=50000000 AND r IS NOT NULL)));
--> statement-breakpoint
CREATE UNIQUE INDEX one_award ON movements(r) WHERE kind='mine';
--> statement-breakpoint
CREATE VIEW ledger_entries AS SELECT id tx_id,src account,-amount delta_micro_emp FROM movements UNION ALL SELECT id,dst,amount FROM movements;
--> statement-breakpoint
CREATE VIEW wallets AS SELECT id user_id,coalesce((SELECT sum(delta_micro_emp) FROM ledger_entries WHERE account=users.id),0) available_micro_emp,coalesce((SELECT sum(delta_micro_emp) FROM ledger_entries JOIN prompts ON account='esc:'||prompts.id WHERE prompts.u=users.id),0) reserved_micro_emp FROM users;
--> statement-breakpoint
CREATE TABLE user_events(id INTEGER PRIMARY KEY AUTOINCREMENT,u TEXT,p TEXT,at INTEGER);
--> statement-breakpoint
CREATE INDEX event_cursor ON user_events(u,id);
--> statement-breakpoint
CREATE INDEX active_users ON users(mode,seen);
--> statement-breakpoint
CREATE INDEX pool ON prompts(closed,expires);
--> statement-breakpoint
CREATE INDEX inbox ON assignments(u,skip);
--> statement-breakpoint
CREATE INDEX replies ON responses(p,u,at);
--> statement-breakpoint
CREATE INDEX by_src ON movements(src,at);
--> statement-breakpoint
CREATE INDEX by_dst ON movements(dst,at);
--> statement-breakpoint
CREATE INDEX by_kind ON movements(kind,at);
--> statement-breakpoint
CREATE INDEX by_prompt ON movements(p);
--> statement-breakpoint
CREATE INDEX device_keys ON keys(u);
--> statement-breakpoint
CREATE INDEX subnets ON users(net,created);
--> statement-breakpoint
CREATE TRIGGER balance BEFORE INSERT ON movements WHEN NEW.src!='mint' AND coalesce((SELECT sum(delta_micro_emp) FROM ledger_entries WHERE account=NEW.src),0)<NEW.amount BEGIN SELECT raise(ABORT,'INSUFFICIENT_EMP'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_u BEFORE UPDATE ON movements BEGIN SELECT raise(ABORT,'IMMUTABLE'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_d BEFORE DELETE ON movements BEGIN SELECT raise(ABORT,'IMMUTABLE'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_rating BEFORE UPDATE OF rating ON responses WHEN OLD.rating IS NOT NULL BEGIN SELECT raise(ABORT,'ALREADY_RATED'); END;
--> statement-breakpoint
CREATE TRIGGER immutable_audit BEFORE UPDATE ON audit_logs BEGIN SELECT raise(ABORT,'IMMUTABLE'); END;
--> statement-breakpoint
CREATE TRIGGER no_delete_audit BEFORE DELETE ON audit_logs BEGIN SELECT raise(ABORT,'IMMUTABLE'); END;
