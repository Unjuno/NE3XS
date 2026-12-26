import {fixture} from './fixture85.mjs';
import {api} from '../nexus/api.mjs';
import assert from 'node:assert/strict';
import {randomUUID as uuid,createHash} from 'node:crypto';
import {checkpoint,migrateD1} from "./qa/schema.mjs";
const {mf,db:DB}=await fixture(checkpoint),origin='https://example.org';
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
 await migrateD1(DB);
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
 const {id:r}=await post(b,'reply',{p,body:'test answer',ask:0});assert.ok(r);
 await Promise.all([post(a,'viewed',{r}),post(a,'viewed',{r})]);
 await fund(2);
 assert.ok((await post(a,'tip',{r,amount:2})).status>=400);
 assert.ok((await post(b,'tip',{r,amount:1})).status>=400);
 await race('tip',{r,amount:1});
 for(const kind of ['tip','question','view_reward'])assert.equal(await query('select count(*) n from movements where kind=?',kind).first('n'),1);
 for(const [u,v] of [[a,1],[b,2]])assert.equal(await query('select sum(delta_micro_emp) n from ledger_entries where account=?',u.id).first('n'),v*1e6);
 assert.equal(await DB.prepare("select count(*) n from prompts").first('n'),2);
 console.log('PASS');
}finally{await mf.dispose()}
