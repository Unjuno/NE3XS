CREATE UNIQUE INDEX one_boost_settlement ON movements(p) WHERE kind IN ('extra_slot','priority_slot');
--> statement-breakpoint
CREATE VIEW priority_delivery(p,u,alias,at,debit) AS SELECT NULL,NULL,NULL,NULL,NULL WHERE 0;
