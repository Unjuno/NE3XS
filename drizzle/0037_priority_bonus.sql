CREATE TABLE priority_offers(p TEXT PRIMARY KEY, recipient TEXT NOT NULL, debit TEXT NOT NULL UNIQUE, micro INTEGER NOT NULL CHECK(micro IN (500000,800000,1000000)));
--> statement-breakpoint
CREATE UNIQUE INDEX one_priority_bonus ON movements(p) WHERE kind='priority_bonus';
--> statement-breakpoint
CREATE TRIGGER commit_priority INSTEAD OF INSERT ON priority_delivery BEGIN
 INSERT INTO assignments(p,u,alias,at,skip) VALUES(NEW.p,NEW.u,NEW.alias,NEW.at,0);
 INSERT INTO movements(id,src,dst,amount,kind,p,r,at,issuer)
 VALUES(NEW.debit,(SELECT u FROM prompts WHERE id=NEW.p),'sink',1000000,
 'priority_slot',NEW.p,NULL,NEW.at,(SELECT u FROM prompts WHERE id=NEW.p));
 INSERT INTO priority_offers
 SELECT NEW.p,NEW.u,NEW.debit,v FROM
 (SELECT coalesce((SELECT v FROM config WHERE k='priority_bonus_micro'),1000000) v)
 WHERE v IN (500000,800000,1000000);
END;
--> statement-breakpoint
CREATE TRIGGER funded_bonus BEFORE INSERT ON movements WHEN NEW.kind='priority_bonus'
 AND NOT EXISTS(
 SELECT 1 FROM priority_offers o JOIN movements d ON d.id=o.debit
 JOIN responses r ON r.id=NEW.r JOIN prompts q ON q.id=o.p
 JOIN assignments a ON a.p=o.p AND a.u=o.recipient
 JOIN users x ON x.id=a.u JOIN users y ON y.id=q.u
 WHERE o.p=NEW.p AND r.p=o.p AND d.p=o.p AND r.u=o.recipient AND NEW.dst=r.u
 AND d.src=q.u AND q.u<>r.u AND d.kind='priority_slot' AND d.dst='sink'
 AND NEW.src='sink' AND NEW.amount=o.micro AND d.amount=1000000
 AND r.at>=d.at AND r.at<q.expires AND q.closed=0 AND a.skip=0 AND x.active=1 AND y.active=1
 AND NOT EXISTS(SELECT 1 FROM blocks WHERE (u=q.u AND v=r.u) OR (v=q.u AND u=r.u)))
 BEGIN SELECT raise(ABORT,'UNFUNDED_PRIORITY_BONUS'); END;
--> statement-breakpoint
CREATE TRIGGER clear_bonus_assignment AFTER DELETE ON assignments
 BEGIN DELETE FROM priority_offers WHERE p=OLD.p AND recipient=OLD.u; END;
--> statement-breakpoint
CREATE TRIGGER clear_bonus_skip AFTER UPDATE OF skip ON assignments WHEN NEW.skip=1
 BEGIN DELETE FROM priority_offers WHERE p=NEW.p AND recipient=NEW.u; END;
