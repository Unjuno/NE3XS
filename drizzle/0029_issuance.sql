CREATE UNIQUE INDEX one_shortage_per_question ON movements(p) WHERE kind='shortage';
--> statement-breakpoint
CREATE UNIQUE INDEX one_signup_grant ON movements(dst) WHERE kind='grant' AND src='mint';
