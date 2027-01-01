import {fixture} from './fixture85.mjs';
import assert from 'node:assert/strict';
import {randomUUID as uuid,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const M=1e6,origin='https://example.org';
const ask=fee=>({body:'test',lang:'ja',tag:'',kind:'adaptive',n:3,priority:0,fee,bounty:0,days:1,context:[]});
async function run(version,start,checks=false){
 const {api}=await import(version==='v90'?'../../b91/nexus/api.mjs':'../nexus/api.mjs');
 const {db,mf}=await fixture(38);
 const q=(sql,...args)=>db.prepare(sql).bind(...args);
 const totals={reads:0,writes:0,sql:0};
 function count(r){totals.reads+=r.meta.rows_read;totals.writes+=r.meta.rows_written;totals.sql++;return r}
 const raw=new WeakMap();
 function wrap(s){
  const w={bind:(...a)=>wrap(s.bind(...a)),all:async()=>count(await s.all()),run:async()=>count(await s.run()),first:async k=>{const r=(await w.all()).results[0];return k===undefined?r??null:r?.[k]??null}};
  raw.set(w,s);return w;
 }
 const DB={prepare:s=>wrap(db.prepare(s)),batch:async a=>(await db.batch(a.map(s=>raw.get(s)))).map(count)};
 async function request(w,path,body,key=uuid()){
  const r=await api(new Request(origin+'/api/'+path,{method:body?'POST':'GET',headers:{Origin:origin,cookie:'__Host-ne3xs='+w.token,'X-NE3XS-Client':'1','Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)}),{DB});
  return {status:r.status,...await r.json()};
 }
 const sync=w=>request(w,'sync/events?cursor=0');
 const fund=(w,n)=>q("insert into movements values(?,'mint',?,?,'fixture',null,null,unixepoch(),null)",uuid(),w.id,n).run();
 try{
 for(const file of ['0039_market','0040_receipts','0041_incremental'])
 for(const sql of readFileSync('drizzle/'+file+'.sql','utf8').split('--> statement-breakpoint'))await db.prepare(sql.trim()).run();
 const users=[];
 for(let i=0;i<4;i++){
  const w={id:uuid(),token:uuid()};users.push(w);
  await db.batch([q("insert into users(id,created,age,mode,seen,lang) values(?,unixepoch()-172800,1,'answer',unixepoch(),'ja')",w.id),q("insert into sessions values(?,?,unixepoch()+600)",createHash('sha256').update(w.token).digest('hex'),w.id),q("insert into first_question values(?)",w.id)]);
  if(start)await fund(w,start*M);
 }
 if(checks){
  const [a,b,c,d]=users;
  await fund(a,3*M-1);assert.equal((await sync(a)).fee,0);
  assert.equal((await request(a,"prompt",ask(3))).status,409);
  await fund(a,1);assert.equal((await sync(a)).fee,3);
  assert.equal((await request(a,'prompt',ask(0))).status,409);
  assert.equal((await request(a,'prompt',ask(3))).status,200);
  for(const more of [{priority:1},{days:2}])assert.equal((await request(b,'prompt',{...ask(0),...more})).status,409);
  const keys=[uuid(),uuid()];
  const pair=await Promise.all(keys.map(k=>request(b,'prompt',ask(0),k)));
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  const i=pair.findIndex(r=>r.status===200);
  assert.equal((await request(b,'prompt',ask(0),keys[i])).id,pair[i].id);
  await q("update prompts set closed=1 where u=?",b.id).run();
  assert.equal((await sync(b)).fee,3);
  const slot=b.id+':free-question';
  await q('update limits set expires=unixepoch()+60 where k=?',slot).run();
  assert.equal((await request(b,'prompt',ask(0))).status,409);
  await q('update limits set expires=unixepoch() where k=?',slot).run();
  assert.equal((await sync(b)).fee,0);
  assert.equal((await request(b,'prompt',ask(0))).status,200);
  await q("create trigger stop_test before insert on prompts begin select raise(abort,'constraint');end").run();
  assert.notEqual((await request(c,'prompt',ask(0))).status,200);
  assert.equal(await q('select count(*) n from limits where k=?',c.id+':free-question').first('n'),0);
  await q("drop trigger stop_test").run();
  await q("delete from first_question where u=?",d.id).run();
  assert.equal((await request(d,'prompt',ask(0))).status,200);
  await q('delete from limits where k=?',d.id+':free-question').run();
  assert.equal((await sync(d)).fee,3);
  console.log('PASS threshold, simultaneous claim, replay, closure, rolling expiry, rollback, legacy first');
  return;
 }
 const prices=[];
 for(const w of users)prices.push((await sync(w)).fee);
 const idle={...totals};
 let posts=0,answers=0;
 for(let i=0;i<4;i++){
  const w=users[i];let r=await request(w,'prompt',ask(prices[i]));
  if(start===2 && version==='v91' && i>0){
   assert.equal(r.error,'PRICE_CHANGED');assert.equal((await sync(w)).fee,3);
   r=await request(w,'prompt',ask(3));
  }
  if(version==='v90' && start<3){assert.equal(r.error,'INSUFFICIENT_EMP');continue}
  assert.equal(r.status,200,JSON.stringify(r));posts++;
  const other=users[(i+1)%4];
  const inbox=await sync(other);
  assert(inbox.prompts.some(p=>p.id===r.id),'scheduled recipient missing');
  const reply=await request(other,'reply',{p:r.id,body:'answer',ask:0});
  assert.equal(reply.status,200,JSON.stringify(reply));answers++;
  const read=await request(w,'viewed',{r:reply.id});
  assert.equal(read.status,200);
 }
 const minted=await q("select coalesce(sum(amount),0)/1000000.0 n from movements where src='mint' and kind!='fixture'").first('n');
 const balances=(await q('select available_micro_emp/1000000.0 b from wallets').all()).results.map(x=>x.b);
 assert.equal(minted,answers);assert.equal(await q('select coalesce(sum(micro),0) n from emp_balance').first('n'),0);
 assert.equal(await q('select count(*) n from emp_balance where micro!=(select sum(delta_micro_emp) from ledger_entries where account=emp_balance.account)').first('n'),0);
 console.log(JSON.stringify({version,start,prices,posts,answers,minted,balances,idle,...totals}));
 }finally{await mf.dispose()}
}
await run('v91',0,true);
for(const start of [0,1,2,3])for(const v of ['v90','v91'])await run(v,start);
