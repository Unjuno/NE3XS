CREATE UNIQUE INDEX one_extra_slot ON movements(p) WHERE kind='extra_slot';
--> statement-breakpoint
CREATE VIEW extra_delivery(p,u,alias,at,debit) AS SELECT NULL,NULL,NULL,NULL,NULL WHERE 0;
--> statement-breakpoint
CREATE TRIGGER commit_extra INSTEAD OF INSERT ON extra_delivery BEGIN
  INSERT INTO assignments(p,u,alias,at,skip) VALUES(NEW.p,NEW.u,NEW.alias,NEW.at,0);
  INSERT INTO movements(id,src,dst,amount,kind,p,r,at,issuer)
  VALUES(NEW.debit,(SELECT u FROM prompts WHERE id=NEW.p),'sink',1000000,
         'extra_slot',NEW.p,NULL,NEW.at,(SELECT u FROM prompts WHERE id=NEW.p));
END;
