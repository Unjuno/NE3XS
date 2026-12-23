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
 const a=await user(),team=await Promise.all(Array.from({length:8},user));
 const read=async w=>{
   const res=await api(new Request(origin+'/api/sync/events?cursor=0',{headers:{cookie:'__Host-ne3xs='+w.token,'X-NE3XS-Client':'1'}}),{DB});
   assert.equal(res.status,200);return res.json();
 };
 const ask={body:'what?',lang:'ja',tag:'',kind:'adaptive',n:3,priority:0,fee:3,bounty:0,days:1,context:[]};
 const fund=n=>query("insert into movements values(?,'mint',?,?,'fixture',null,null,unixepoch(),null)",uuid(),a.id,n*1e6).run();
 const bal=async id=>(await query("select micro from emp_balance where account=?",id).first('micro')||0)/1e6;
 const counts=p=>query("select sum(kind='view_reward') base,sum(kind='extra_reward') extra,sum(kind='refund') refunds from movements where p=?",p).first();
 await fund(10);
 assert.equal((await post(a,'prompt',{...ask,maxSpend:5})).status,403);
 await query("update users set created=unixepoch()-200000 where id=?",a.id).run();
 for(const body of [{...ask,maxSpend:11},{...ask,maxSpend:2},{...ask,maxSpend:3,priority:1,boostFee:1},{...ask,maxSpend:4,days:2},{...ask,maxSpend:3.5}])assert.notEqual((await post(a,'prompt',body)).status,200);
 assert.equal(await bal(a.id),10);
 const key=uuid(),body={...ask,maxSpend:6};
 const twins=await Promise.all([post(a,'prompt',body,key),post(a,'prompt',body,key)]);
 const p=twins[0].id;
 assert.ok(p);assert.equal(twins[1].id,p);assert.equal(await bal(a.id),4);assert.equal(await bal('esc:'+p),3);
 async function answerAll(p){
 const ids=[];
 for(const w of team){
  await query("insert or ignore into assignments values(?,?,?,unixepoch(),0)",p,w.id,uuid()).run();
  const v=await post(w,'reply',{p,body:'test',ask:0});
  assert.equal(v.status,200);ids.push(v.id);
 }
 return ids;
 }
 const budget=await read(a);
 assert.equal(budget.reserved,3000000);
 assert.equal(budget.prompts.find(x=>x.id===p).bounty,0);
 const ids=await answerAll(p);
 const view=async ids=>{const [r,...also]=ids;return post(a,'viewed',also.length?{r,also}:{r})};
 assert.notEqual((await post(a,'release',{r:ids[0],amount:1})).status,200);
 await view([ids[3],ids[6]]);
 await DB.prepare("create trigger stop_extra before insert on movements when new.kind='extra_reward' begin select raise(abort,'TEST_FAULT');end").run();
 assert.notEqual((await view(ids.slice(0,4))).status,200);
 assert.equal((await counts(p)).base,2);
 await DB.prepare("drop trigger stop_extra").run();
 await Promise.all([view(ids),view(ids.slice().reverse()),view(ids.slice(1,3))]);
 assert.deepEqual(await counts(p),{base:3,extra:3,refunds:0});
 assert.equal(await bal('esc:'+p),0);
 assert.equal(await bal(a.id),4);
 await fund(10);
 const q=(await post(a,'prompt',{...ask,maxSpend:8})).id;
 const rs=await answerAll(q);
 await view(rs.slice(0,4));
 await Promise.all([post(a,'close',{p:q}),post(a,'close',{p:q})]);
 assert.equal((await view(rs.slice(4,5))).status,200);
 assert.deepEqual(await counts(q),{base:3,extra:1,refunds:1});
 assert.equal(await bal(a.id),10);
 assert.equal(await bal('esc:'+q),0);
 const z=(await post(a,'prompt',ask)).id;
 const first=await answerAll(z);assert.equal((await view(first.slice().reverse())).status,200);
 assert.deepEqual(await counts(z),{base:3,extra:0,refunds:0});
 for(const id of first.slice(-3))assert.ok(await query("select 1 ok from movements where r=? and kind='view_reward'",id).first('ok'));
 assert.equal(await query("select count(*) n from emp_balance e where e.micro<>(select sum(delta_micro_emp) from ledger_entries where account=e.account)").first('n'),0);
 assert.equal(await query('select sum(delta_micro_emp) n from ledger_entries').first('n'),0);
 const other=await user();
 await query("update users set created=unixepoch()-200000 where id=?",other.id).run();
 await query("insert into movements values(?,'mint',?,2000000,'fixture',null,null,unixepoch(),null)",uuid(),other.id).run();
 const free=await post(other,'prompt',{...ask,fee:0,maxSpend:2});
 assert.equal(free.status,200);
 assert.equal(await bal(other.id),0);
 await query("update prompts set expires=unixepoch()-1 where id=?",free.id).run();
 await query("update config set v=0 where k='gc'").run();
 await query("update users set seen=0 where id=?",other.id).run();
 await read(other);
 assert.equal(await bal(other.id),2);
 assert.equal(await bal("esc:"+free.id),0);
 const legacy=await user(),old=uuid();
 await query("insert into prompts values(?,?,'past','[]','ja','','adaptive',10,0,unixepoch(),unixepoch()+600,0)",old,legacy.id).run();
 const previous=await answerAll(old);
 assert.equal((await post(legacy,'viewed',{r:previous[0],also:previous.slice(1)})).status,200);
 assert.equal((await counts(old)).base,8);
 const young=await user();
 await query("update users set created=unixepoch()-200000 where id=?",young.id).run();
 await query("insert into movements values(?,'mint',?,70000000,'fixture',null,null,unixepoch(),null)",uuid(),young.id).run();
 const sets=[];
 for(let i=0;i<2;i++){
   const q=await post(young,'prompt',{...ask,maxSpend:5});
   assert.equal(q.status,200);
   const r=await answerAll(q.id);sets.push(r);
   assert.equal((await post(young,'viewed',{r:r[0],also:r.slice(1,3)})).status,200);
 }
 await query("insert into movements values(?,?,?,49000000,'release',null,null,unixepoch(),?)",uuid(),young.id,team[4].id,young.id).run();
 assert.equal((await post(young,'viewed',{r:sets[0][4],also:[sets[1][4]]})).status,200);
 const volume=()=>query("select sum(amount) total from movements where issuer=? and dst=? and kind in ('release','tip','extra_reward')",young.id,team[4].id).first('total');
 assert.equal(await volume(),50000000);
 assert.notEqual((await post(young,'tip',{r:sets[0][4],amount:1})).status,200);
 assert.equal(await volume(),50000000);
 assert.equal(await query('select sum(delta_micro_emp) n from ledger_entries').first('n'),0);
 console.log('PASS per-recipient cross-question batch at 49/50/51 EMP plus tip refusal');
 console.log('PASS legacy, free budget, expiry, masked bounty');
 console.log('PASS spending limits, retries, 8 voices, view order, race, atomic rollback, close, refunds, balances');
}finally{await mf.dispose()}
