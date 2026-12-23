// The owner credential authorizes a receipt; it cannot prove human attention.
const award=(batch)=>`insert into movements
 select ${batch?"json_extract(batch.value,'$[1]')":"?"},'mint',r.u,1000000,'view_reward',p.id,r.id,unixepoch(),p.u
 from ${batch?"json_each(?) batch join responses r on r.id=json_extract(batch.value,'$[0]')":"responses r"} join prompts p on p.id=r.p
 join assignments a on a.p=p.id and a.u=r.u
 join users x on x.id=r.u join users y on y.id=p.u
 where ${batch?"":"r.id=? and "}p.u=? and r.u<>p.u and p.kind='adaptive'
 and r.at>=(select v from config where k='view_from')
 and x.active=1 and y.active=1 and p.expires>unixepoch() and a.skip=0
 and not exists(select 1 from blocks where (u=p.u and v=r.u) or (v=p.u and u=r.u))
 and not exists(select 1 from movements m where m.p=p.id and m.r=r.id
  and m.kind in ('view_reward','contribution','shortage','mine','extra_share'))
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
