import {fixture} from './fixture85.mjs';
const {api}=await import(process.argv[2]?'../../'+process.argv[2]+'/nexus/api.mjs':'../nexus/api.mjs');
import assert from 'node:assert/strict';
import {randomUUID as uuid,createHash} from 'node:crypto';
const {mf,db:DB}=await fixture(43),origin='https://example.org';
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
try{
 const a=await user(),outsider=await user(),users=await Promise.all([user(),user(),user()]);
 const ask={body:'test',lang:'ja',tag:'',kind:'adaptive',n:3,priority:0,fee:0,bounty:0,days:1,context:[]};
 const {id:p}=await post(a,'prompt',ask);
 const ids=[];
 for(const w of users){
   await query('insert or ignore into assignments values(?,?,?,unixepoch(),0)',p,w.id,uuid()).run();
   const v=await post(w,'reply',{p,body:'hello',ask:0});
   assert.equal(v.status,200);ids.push(v.id);
 }
 const [r,b,c]=ids,group={r,also:[b,c]},key=uuid();
 const count=()=>query("select count(*) n from movements where kind='view_reward'").first('n');
 assert.equal((await post(outsider,'viewed',group)).status,403);
 assert.equal((await post(a,'viewed',{r,also:[b,uuid()]})).status,403);
 assert.equal((await post(a,'viewed',{r,also:[r]})).status,400);
 assert.equal((await post(a,'viewed',group,uuid(),true)).status,503);
 await DB.prepare("create trigger stop_second before insert on movements when new.kind='view_reward' and exists(select 1 from movements where kind='view_reward') begin select raise(abort,'TEST_FAULT');end").run();
 assert.notEqual((await post(a,'viewed',group,key)).status,200);
 assert.equal(await count(),0);
 await DB.prepare("drop trigger stop_second").run();
 const all=await Promise.all([post(a,'viewed',group,key),post(a,'viewed',group,key),post(a,'viewed',{r:b,also:[c]}),post(a,'viewed',{r})]);
 assert.deepEqual(all.map(x=>x.status),[200,200,200,200]);
 assert.equal(all[0].awarded,all[1].awarded);
 assert.equal(all[0].awarded+all[2].awarded+all[3].awarded,3);
 assert.equal((await post(a,"viewed",group)).awarded,0);
 assert.equal((await post(a,'viewed',{r},key)).status,409);
 assert.equal(await count(),3);
 for(const w of users)assert.equal(await query("select micro from emp_balance where account=?",w.id).first('micro'),1e6);
 assert.equal(await query("select sum(delta_micro_emp) n from ledger_entries").first('n'),0);
 const minute=Math.floor(Date.now()/60000),k=a.id+':w'+minute;
 await query("update limits set n=58 where k=?",k).run();
 assert.equal((await post(a,'viewed',group)).status,429);
 assert.equal((await post(a,'viewed',{r,also:[b]})).status,200);
 assert.equal(await query("select n from limits where k=?",k).first('n'),60);
 assert.equal(await count(),3);
 console.log('PASS batch authorization, pause, rollback, retries, overlaps, balances, weighted quota');
}finally{await mf.dispose()}
