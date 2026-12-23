// Private server-side statement. Do not use OR IGNORE: an error MUST undo both inserts.
const statement=(delivery,gate)=>`INSERT INTO ${delivery}(p,u,alias,at,debit)
 SELECT p.id,x.id,?,unixepoch(),?
 FROM prompts p JOIN users owner ON owner.id=p.u JOIN users x ON x.id=?
 WHERE p.id=? AND p.u=? AND owner.active=1 AND x.active=1 AND x.id<>p.u
 AND x.mode='answer' AND (?=1 OR x.seen>unixepoch()-45)
 AND instr(','||x.lang||',',','||p.lang||',')>0
 AND p.kind='adaptive' AND p.closed=0 AND p.expires>unixepoch()
 AND NOT EXISTS(SELECT 1 FROM responses rr WHERE rr.p=p.id)
 AND NOT EXISTS(SELECT 1 FROM blocks WHERE (u=x.id AND v=p.u) OR (u=p.u AND v=x.id))
 AND NOT EXISTS(SELECT 1 FROM assignments a WHERE a.p=p.id AND a.u=x.id)
 AND (SELECT count(*) FROM assignments a WHERE a.p=p.id AND a.skip=0)=?
 AND NOT EXISTS(SELECT 1 FROM movements m WHERE m.p=p.id AND m.kind IN ('extra_slot','priority_slot'))
 AND ${gate}
 AND (SELECT count(*) FROM assignments a CROSS JOIN prompts z ON a.p=z.id
 WHERE a.u=x.id AND a.skip=0 AND z.closed=0 AND z.expires>unixepoch()
 AND NOT EXISTS(SELECT 1 FROM responses r WHERE r.p=a.p AND (z.kind='adaptive' OR r.u=a.u)))<x.cap
 RETURNING p,u`;

export const claimExtra=statement('extra_delivery',
  "NOT EXISTS(SELECT 1 FROM waiting_first WHERE pending<>p.id AND until_ts>unixepoch())");
// Only an unserved order competing with another pending question may jump.
// Global, conservative: even unrelated languages can disable a jump.
export const claimPriority=statement('priority_delivery',`
  EXISTS(SELECT 1 FROM waiting_first WHERE pending=p.id AND until_ts>unixepoch())
  AND EXISTS(SELECT 1 FROM waiting_first WHERE pending=? AND pending<>p.id AND until_ts>unixepoch())
  AND NOT EXISTS(SELECT 1 FROM waiting_first w JOIN prompts q ON q.id=w.pending
    WHERE w.until_ts>unixepoch() AND (q.created<=unixepoch()-5 OR
      q.created<=coalesce((SELECT max(at) FROM movements WHERE kind='priority_slot'),-1)))`);
