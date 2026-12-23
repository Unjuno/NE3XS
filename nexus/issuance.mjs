// Executed after inserting a reply, inside the same write transaction.
// Only the first saved response to a delayed question can qualify.
// Count the just-served question in pre-delivery demand.
export const signupGrant = `insert into movements select ?,'mint',?,3000000,'grant',null,null,?,null
  where (select count(*) from users where net=? and created>?)<=2`;

export const shortageAward = `insert into movements
with candidate as materialized (
  select r.u recipient,p.u owner,p.id question,r.id response,r.at t,
    r.at-r.at%86400 start from responses r join prompts p on p.id=r.p
    join users a on a.id=r.u join users b on b.id=p.u
    where r.id=? and p.kind='adaptive' and p.created<=r.at-60
      and r.u<>p.u and a.created<=r.at-604800 and b.created<=r.at-604800
      and a.active=1 and b.active=1 and length(trim(r.body))>=12
      and not exists(select 1 from responses x where x.p=p.id and x.id<>r.id)
), demand as (
  select count(distinct p.u) n from candidate c cross join prompts p
    join users b on b.id=p.u where b.active=1 and b.created<=c.t-604800
    and p.kind='adaptive' and p.closed=0 and p.expires>c.t and p.created<=c.t-60
    and (p.id=c.question or not exists(select 1 from responses x where x.p=p.id))
), supply as (
  select count(*) n from (
    select id from candidate c cross join users where active=1 and mode='answer' and cap>0 and seen>=c.t-45
    union select u from candidate c cross join responses where at>c.t-60
  )
)
select ?,'mint',recipient,1000000,'shortage',question,response,t,owner
from candidate c where
  (select n from demand)>=5 and (select n from demand)>2*(select n from supply)
  and not exists(select 1 from movements where kind in ('shortage','contribution') and at>=c.start
    and ((issuer=owner and dst=recipient) or (issuer=recipient and dst=owner)))
  and (select count(*) from movements where kind in ('shortage','contribution') and dst=recipient and at>=c.start)<3
  and (select coalesce(sum(case when kind='utility' then amount else -amount end),0)
       from movements where kind in ('utility','grant','shortage','contribution') and at>=c.start)>=1000000`;

// Only a paid priority purchase funds this credit. The FK to assignments
// and the reply guard establish delivery. Run inside the same D1 batch.
export const contributionAward = `insert into movements
select ?, 'mint',r.u,1000000,'contribution',p.id,r.id,r.at,p.u
from responses r join prompts p on r.p=p.id
where r.id=? and p.kind='adaptive' and p.priority>0 and p.u<>r.u
and exists(select 1 from movements m where m.p=p.id and m.src=p.u
  and m.dst='sink' and m.kind='utility' and m.r is null and m.amount>=1000000)
and not exists(select 1 from responses x where x.p=p.id and x.id<>r.id)
and not exists(select 1 from movements m where m.p=p.id and kind in ('shortage','contribution'))
and not exists(select 1 from movements m where m.kind in ('shortage','contribution')
  and m.at>=r.at-r.at%86400 and ((m.dst=r.u and m.issuer=p.u) or (m.dst=p.u and m.issuer=r.u)))
and (select count(*) from movements m where m.dst=r.u and m.at>=r.at-r.at%86400
  and m.kind in ('shortage','contribution'))<3`;
