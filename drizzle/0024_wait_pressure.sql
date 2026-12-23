CREATE INDEX recent_wait_supply ON responses(at,p,u);
--> statement-breakpoint
CREATE VIEW wait_pressure AS
WITH supply AS (
  SELECT p.lang,count(distinct r.u) AS workers
  FROM responses r INDEXED BY recent_wait_supply JOIN prompts p ON p.id=r.p
  WHERE r.at>unixepoch()-15 AND p.kind='adaptive' AND r.body!=''
  GROUP BY p.lang
), demand AS (
  SELECT p.lang,count(*) AS pending,
    max(CASE WHEN c.p IS NULL THEN unixepoch()-p.created ELSE 0 END) AS oldest
  FROM prompts p LEFT JOIN wait_credit c ON c.p=p.id
  WHERE p.closed=0 AND p.expires>unixepoch() AND p.kind='adaptive'
    AND NOT EXISTS(SELECT 1 FROM responses r WHERE r.p=p.id)
  GROUP BY p.lang
)
SELECT lang,pending,oldest,coalesce(workers,0) AS recent,
 CASE WHEN oldest>=30 OR workers IS NULL THEN 0
      WHEN workers*2>=pending THEN 0
      WHEN oldest>=27 THEN 10
      WHEN workers*4<=pending THEN 20
      WHEN workers*2<pending THEN 10 ELSE 0 END AS seconds
FROM demand LEFT JOIN supply USING(lang);
