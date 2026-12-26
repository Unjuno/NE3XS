DROP TRIGGER routing_refresh_3;
--> statement-breakpoint
CREATE TRIGGER routing_refresh_3 AFTER INSERT ON responses BEGIN
 -- Bound the assignment_feed95 scan to the target time or later. The
 -- rowid test below still settles ties at the same timestamp.
 -- The input is unique on (p,u). LIMIT 1 OFFSET 0 keeps pos from
 -- being recomputed for each use in the JSON update below.
 -- Only the first reply to a question increments answered. Preserve the
 -- assignment order (timestamp, rowid) used by routing_source, even on ties.
 UPDATE routing_stats SET rated=rated+(NEW.rating IS NOT NULL),
 total=total+coalesce(NEW.rating,0),answered=answered+1,
 signals=CASE WHEN pos<json_array_length(signals) THEN
 json_set(signals,'$['||pos||'][4]',coalesce(NEW.rating,3),
 '$['||pos||'][5]',length(NEW.body)<=140,'$['||pos||'][6]',NEW.at-started)
 ELSE signals END
 FROM (SELECT a.at started,(SELECT count(*) FROM (SELECT 1 FROM assignments b WHERE b.u=a.u AND b.at>=a.at AND
 (b.at>a.at OR (b.at=a.at AND b.rowid>a.rowid)) LIMIT 24)) pos
 FROM assignments a WHERE a.u=NEW.u AND a.p=NEW.p LIMIT 1 OFFSET 0) WHERE u=NEW.u
 AND NOT EXISTS(SELECT 1 FROM responses WHERE p=NEW.p AND u=NEW.u AND rowid<>NEW.rowid);
 -- Multiple messages in a follow-up can change min time and max rating.
 INSERT INTO routing_stats SELECT * FROM routing_source WHERE u=NEW.u AND
 (NOT EXISTS(SELECT 1 FROM routing_stats WHERE u=NEW.u) OR
 EXISTS(SELECT 1 FROM responses WHERE p=NEW.p AND u=NEW.u AND rowid<>NEW.rowid))
 ON CONFLICT(u) DO UPDATE SET rated=excluded.rated,total=excluded.total,
 received=excluded.received,answered=excluded.answered,signals=excluded.signals;
END;
