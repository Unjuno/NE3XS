import {fixture} from './fixture85.mjs';
import {api} from '../nexus/api.mjs';
import assert from 'node:assert/strict';
import {randomUUID as uuid,createHash} from 'node:crypto';
const {mf,db:DB}=await fixture(38),origin='https://example.org';
const query=(s,...args)=>DB.prepare(s).bind(...args);
async function user(){
 const id=uuid(),token=uuid();
 await DB.batch([query("insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,'ask',0)",id),query('insert into sessions values(?,?,unixepoch()+600)',createHash('sha256').update(token).digest('hex'),id)]);
 return {id,token};
}
async function post(w,path,body,k=uuid(),pause=false){
 const r=await api(new Request(origin+'/api/'+path,{method:'POST',headers:{Origin:origin,cookie:'__Host-ne3xs='+w.token,'X-NE3XS-Client':'1','Content-Type':'application/json','Idempotency-Key':k},body:JSON.stringify(body)}),{DB,FF_EMP_MUTATIONS_PAUSED:String(pause)});
 return {status:r.status,...await r.json()};
}
async function migration(name){
 const {readFileSync}=await import('node:fs');
 for(const q of readFileSync(name,'utf8').split('--> statement-breakpoint'))await DB.prepare(q.trim()).run()
}
try{
 await migration('drizzle/0039_market.sql');await migration('drizzle/0040_receipts.sql');await migration('drizzle/0041_incremental.sql');
 if(process.env.COMPACT93)await migration('drizzle/0042_compact.sql');
 const c=await user(),d=await user(),stream={};
 const read=async w=>(await api(new Request(origin+'/api/sync/events?cursor=0',{headers:{cookie:'__Host-ne3xs='+w.token,'X-NE3XS-Client':'1'}}),{DB,stream})).status;
 assert.equal(await read(c),200);
 await query('delete from sessions where u=?',c.id).run();
 assert.equal(await read(c),401);
 await query('update sessions set expires=unixepoch()-1 where u=?',d.id).run();
 assert.equal(await read(d),401);
 const e=await user();
 await query('update users set active=0 where id=?',e.id).run();assert.equal(await read(e),401);
 const l=await user(),min=Math.floor(Date.now()/60000);
 for(const minute of [min,min+1])for(const [suffix,n] of [['r',89],['w',59]])await query('insert into limits values(?,?,unixepoch()+120)',l.id+':'+suffix+minute,n).run();
 assert.equal(await read(l),200);assert.equal(await read(l),429);
 const mode={mode:'answer',lang:['ja'],tags:''};
 assert.equal((await post(l,'mode',mode)).status,200);
 assert.equal((await post(l,'mode',{...mode,mode:'ask'})).status,429);
 assert.equal(await query('select mode from users where id=?',l.id).first('mode'),'answer');
 await query("update users set mode='ask' where id=?",l.id).run();
 console.log('PASS cached stream revocation, expiry, disabled account, 90/91 reads and 60/61 writes');
 const a=await user(),b=await user();
 const ask=fee=>({body:'test',lang:'ja',tag:'',kind:'adaptive',n:3,priority:0,fee,bounty:0,days:1,context:[]});
 async function race(path,body){
 const keys=[uuid(),uuid()];
 const rows=await Promise.all(keys.map(k=>post(a,path,body,k)));
 console.log(path,rows.map(r=>[r.status,r.error]));
 const idx=rows.findIndex(r=>r.status===200);
 assert.equal(rows.filter(r=>r.status===200).length,1);
 assert.ok(rows[1-idx].status>=400&&rows[1-idx].status<500);
 const replay=await post(a,path,body,keys[idx]);assert.equal(replay.status,200);assert.equal(replay.id,rows[idx].id);
 return rows[idx].id;
 }
 const first=await race('prompt',ask(0));
 await query("update prompts set closed=1 where id=?",first).run();
 assert.equal((await post(a,'prompt',ask(0))).status,409);
 const low=await post(a,'prompt',ask(3));console.log('low',low.status,low.error);assert.equal(low.error,"INSUFFICIENT_EMP");
 const fund=n=>query("insert into movements values(?,'mint',?,?,'fixture',null,null,unixepoch(),null)",uuid(),a.id,n*1e6).run();
 await fund(3);
 const p=await race('prompt',ask(3));
 await query('insert or ignore into assignments values(?,?,?,unixepoch(),0)',p,b.id,uuid()).run();
 const body={p,body:'test answer',ask:0},k=uuid();
 const outsider=await user();
 assert.equal((await post(outsider,'reply',body)).status,404);
 const pair=await Promise.all([post(b,'reply',body,k),post(b,'reply',body,k)]);
 const r=pair[0].id;assert.ok(r);assert.equal(pair[1].id,r);
 assert.equal((await post(b,'reply',{...body,body:'different'},k)).status,409);
 assert.equal((await post(b,'reply',body)).status,409);
 assert.equal(await query('select count(*) n from responses where p=?',p).first('n'),1);
 assert.equal(await query('select sum(replies) n from owner_daily').first('n'),1);
 assert.equal((await post(outsider,'viewed',{r})).status,404);
 assert.equal((await post(b,'viewed',{r})).status,403);
 assert.equal((await post(a,'viewed',{r},uuid(),true)).status,503);
 assert.equal(await query("select count(*) n from movements where kind='view_reward'").first('n'),0);
 console.log('PASS duplicate reply, changed payload, unauthorized answer/view, pause and daily counts');
 await Promise.all([post(a,'viewed',{r}),post(a,'viewed',{r})]);
 await fund(2);
 assert.ok((await post(a,'tip',{r,amount:2})).status>=400);
 assert.ok((await post(b,'tip',{r,amount:1})).status>=400);
 await race('tip',{r,amount:1});
 for(const kind of ['tip','question','view_reward'])assert.equal(await query('select count(*) n from movements where kind=?',kind).first('n'),1);
 for(const [u,v] of [[a,1],[b,2]])assert.equal(await query('select sum(delta_micro_emp) n from ledger_entries where account=?',u.id).first('n'),v*1e6);
 assert.equal(await DB.prepare("select count(*) n from prompts").first('n'),2);
 async function audit(){
  for(const [one,two] of [['select account,sum(delta_micro_emp) from ledger_entries group by account','select * from emp_balance'],['select * from routing_source where received>0','select * from routing_stats where received>0']]){
   for(const [x,y] of [[one,two],[two,one]])assert.deepEqual((await DB.prepare(x+' except '+y).all()).results,[]);
  }
 }
 await audit();
 const before=await query('select count(*) n from movements').first('n');
 await assert.rejects(DB.batch([query("insert into movements values(?,'mint',?,1,'fixture',null,null,unixepoch(),null)",uuid(),a.id),query("insert into movements values(?,?,?,999999999,'fixture',null,null,unixepoch(),null)",uuid(),a.id,b.id)]),/INSUFFICIENT_EMP/);
 assert.equal(await query('select count(*) n from movements').first('n'),before);
 await audit();
 console.log('PASS injected second-statement failure, rollback, routing and balances');
 if(process.env.COMPACT93)await migration('tests/rollback/0042.sql');
 await migration('tests/rollback41.sql');
 await migration('tests/rollback40.sql');await migration('drizzle/0040_receipts.sql');await migration('drizzle/0041_incremental.sql');
 if(process.env.COMPACT93)await migration('drizzle/0042_compact.sql');
 await audit();
 console.log('PASS concurrent debit, reward, tip, ledger reconciliation, rollback and reapply');
}finally{await mf.dispose()}
