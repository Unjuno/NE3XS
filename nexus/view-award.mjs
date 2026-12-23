// The owner credential authorizes a receipt; it cannot prove human attention.
// Freeze eligible recipients and prior payouts before the first ledger
// write. D1 serializes concurrent statements. The order inside a coalesced
// request is the order in which the browser confirmed dwell.
const award=(batch)=>`insert into movements
 with candidates as materialized (
 select ${batch?"json_extract(batch.value,'$[1]')":"?"} mid,
 ${batch?"batch.key":"0"} pos,r.u author,p.id question,r.id reply,p.u owner,
 cap.n slots,y.created joined_at
 from ${batch?"json_each(?) batch join responses r on r.id=json_extract(batch.value,'$[0]')":"responses r"} join prompts p on p.id=r.p
 join assignments a on a.p=p.id and a.u=r.u
 join users x on x.id=r.u join users y on y.id=p.u
 left join limits cap on cap.k='award:'||p.id
 where ${batch?"":"r.id=? and "}p.u=? and r.u<>p.u and p.kind='adaptive'
 and r.at>=(select v from config where k='view_from')
 and x.active=1 and y.active=1 and p.expires>unixepoch() and a.skip=0
 and (cap.n is null or p.closed=0)
 and not exists(select 1 from blocks where (u=p.u and v=r.u) or (v=p.u and u=r.u))
 and not exists(select 1 from movements m where m.p=p.id and m.r=r.id
  and m.kind in ('view_reward','extra_reward','contribution','shortage','mine','extra_share'))
 and (cap.n is null or not exists(select 1 from movements m where m.p=p.id
  and m.dst=r.u and m.kind in ('view_reward','extra_reward')))),
 ${batch?` ranked as materialized (
 select *,row_number() over(partition by question order by pos) seq,
 case when slots is null then 12 else max(0,slots-(select count(*) from movements m
 where m.p=question and m.kind='view_reward')) end remaining,
 coalesce((select micro from emp_balance where account='esc:'||question),0)/1000000 funds
 from (select *,row_number() over(partition by question,author order by pos) voice from candidates)
 where slots is null or voice=1),
 eligible as materialized (
 select *,sum(seq>remaining) over(partition by author order by pos) peer_units
 from ranked where seq<=remaining+funds)
`:`eligible as materialized (
 select *,1 seq,1 peer_units,
 case when slots is null then 1 else max(0,slots-(select count(*) from movements m
 where m.p=question and m.kind='view_reward')) end remaining
 from candidates)`}
 select mid,case when seq<=remaining then 'mint' else 'esc:'||question end,
 author,1000000,case when seq<=remaining then 'view_reward' else 'extra_reward' end,
 question,reply,unixepoch(),owner from eligible
 where case when seq<=remaining then 1
 ${batch?"":`when coalesce((select micro from emp_balance where account='esc:'||question),0)<1000000 then 0`}
 when joined_at<=unixepoch()-604800 then 1
 else coalesce((select sum(amount) from movements m where m.issuer=eligible.owner
   and m.dst=eligible.author and m.kind in ('tip','release','extra_reward') and m.at>unixepoch()-86400),0)
   +peer_units*1000000<=50000000 end
 on conflict(r) where kind='view_reward' do nothing`;
export const credit=award(false);
export const creditBatch=award(true)+" returning dst";
// At most 128 latest ledger entries, fixed work independent of user count.
export const recent=`select count(*) n,sum(kind='view_reward') awards,
 coalesce(sum(case when kind='utility' then amount else 0 end),0)/1000000.0 spent
 from (select kind,amount from movements order by rowid desc limit 128)
 where kind in ('view_reward','utility')`;
export function prices(base,{n,awards,spent}){
 const step=n<16?0:awards>spent*1.25?1:awards<spent*.75?-1:0;
 return [0,Math.max(1,base[1]+step),Math.min(10,base[2]+step)];
}
const cache=new WeakMap();
export async function quoteWindow(db,now,read){
 let hit=cache.get(db);
 if(!hit || now>=hit.until){
  hit={until:now+30,value:read().catch(e=>{cache.delete(db);throw e})};
  cache.set(db,hit);
 }
 return hit.value;
}
