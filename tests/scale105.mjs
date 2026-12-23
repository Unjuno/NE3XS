import {fixture} from './fixture85.mjs';
import {randomUUID as id,createHash} from 'node:crypto';
const free=process.env.FREE==='1';
const variant=process.argv[2],count=+process.argv[3]||8,n=Number(process.env.ACCOUNTS||104);
const {api}=await import(variant ? '../../'+variant+'/nexus/api.mjs' : '../nexus/api.mjs');
const {db,mf}=await fixture(43),orig=new WeakMap(),m={read:0,write:0,sql:0};
function log(r){m.read+=r.meta.rows_read;m.write+=r.meta.rows_written;m.sql++;return r}
function wrap(s,q){
 const w={bind:(...a)=>wrap(s.bind(...a),q),all:async()=>log(await s.all(),q),run:async()=>log(await s.run(),q),first:async k=>{const r=(await w.all()).results[0];return k===undefined?r??null:r?.[k]??null}};
 orig.set(w,[s,q]);return w;
}
const DB={prepare:q=>wrap(db.prepare(q),q),batch:async a=>{const b=a.map(x=>orig.get(x));return(await db.batch(b.map(x=>x[0]))).map((r,i)=>log(r,b[i][1]))}};
try{
const persons=Array.from({length:n},()=>({u:id(),token:id()}));
for(const [i,{u,token}] of persons.entries()){
await db.batch([db.prepare('insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,?,unixepoch()-6)').bind(u,i<count?'ask':'answer'),
db.prepare('insert into sessions values(?,?,unixepoch()+600)').bind(createHash("sha256").update(token).digest("hex"),u),
...free?[]:[db.prepare("insert into movements values(?,'mint',?,10000000,'grant',null,null,unixepoch(),null)").bind(id(),u)]])
}
async function call(
  who,
  path,
  body,
  key = id(),
  origin = "https://example.org",
) {
  let r = await api(
    new Request("https://example.org/api/" + path, {
      headers: {
        cookie: "__Host-ne3xs=" + who.token,
        "X-NE3XS-Client": "1",
        "content-type": "application/json",
        Origin: origin,
        "Idempotency-Key": key,
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    }),
    { DB },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = (w) => call(w, "sync/events");
const ask=persons.slice(0,count),team=persons.slice(count);
const body={fee:free?0:3,body:'question',lang:'ja',tag:'travel',kind:'adaptive',context:[],bounty:0,priority:0,boostFee:1,goal:'speed',n:3,days:1};
const legacy=variant==='cand103',maxSpend=Number(process.argv[4]||3);
if(maxSpend>3)body.maxSpend=maxSpend;
const t=performance.now(),ps=await Promise.all(ask.map(w=>call(w,'prompt',body)));
if(ps.some(p=>p.status!==200))throw Error(JSON.stringify(ps[0]));
const used=new Set(),times=[],accepted=[],errors=[];
async function respond(w,p){
 const a=await call(w,'reply',{p,body:'reply',ask:0});
 if(a.status===200) accepted.push([p,a.id]);else errors.push(a.status)
}
const initial=(await db.prepare('select p,u from assignments where skip=0').all()).results;
await Promise.all(ps.map(async({id:p},i)=>{
 const w=team.find(w=>initial.some(x=>x.u===w.u&&x.p===p)&&!used.has(w));
 if(!w)return;
 used.add(w);await sync(w);await respond(w,p);
 const state=await sync(ask[i]);if(!state.replies?.some(x=>x.p===p))throw Error('missing first');
 times.push(Math.round(performance.now()-t))
}));
const first={...m};
if(process.env.FIRST_ONLY){
 console.log(JSON.stringify({variant,free,maxSpend,count,times,first,errors}));
}else{
for(const w of team.filter(w=>!used.has(w))){
 const state=await sync(w);
 const p=state.prompts.find(x=>ps.some(z=>z.id===x.id)&&(!x.covered||x.extraUntil>Date.now()/1000||x.reward||x.opinion===2));
 if(p)await respond(w,p.id)
}
const routing={...m},nums=[];
for(const [i,{id:p}] of ps.entries()){
 await sync(ask[i]);const rows=accepted.filter(x=>x[0]===p);nums.push(rows.length);
 while(rows.length){const [r,...also]=rows.splice(0,process.env.BULK?12:1).map(x=>x[1]);const v=await call(ask[i],'viewed',also.length?{r,also}:{r});if(v.status!==200)throw Error(JSON.stringify(v))}
}
const metrics={...m};
const check=async()=>db.prepare(`select
 (select sum(delta_micro_emp) from ledger_entries) net,
 (select count(*) from emp_balance e where micro<>(select sum(delta_micro_emp) from ledger_entries where account=e.account)) mismatches,
 count(distinct r) rewarded,count(*) filter(where kind in ('view_reward','extra_reward')) paid,
 sum(case when kind='question' then amount else 0 end)/1000000 fees,
 sum(case when kind='extra_reward' then amount else 0 end)/1000000 extra,
 sum(case when kind='refund' then amount else 0 end)/1000000 refund,
 sum(case when kind='view_reward' then amount else 0 end)/1000000 minted,
 coalesce((select sum(micro) from emp_balance where account like 'esc:%'),0)/1000000 held
 from movements`).first();
const audit=await check(),sum=f=>nums.reduce((t,x)=>t+f(x),0);
if(audit.net||audit.mismatches||audit.rewarded!==audit.paid||audit.fees!==body.fee*count||
 audit.minted!==sum(x=>legacy?x:Math.min(x,3))||
 audit.extra!==sum(x=>Math.min(Math.max(0,x-3),maxSpend-3))||
 audit.held+audit.extra!==(maxSpend-3)*count||errors.length)throw Error(JSON.stringify({audit,nums,errors}));
for(const [i,{id:p}] of ps.entries())if((await call(ask[i],'close',{p})).status!==200)throw Error('close');
const after=await check();
if(after.held||after.net||after.mismatches||after.refund!==audit.held)throw Error('refund');
console.log(JSON.stringify({variant,free,maxSpend,count,times,nums,first,routing,m:metrics,audit,refund:after.refund}))
}
}finally{await mf.dispose()}
