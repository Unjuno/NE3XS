import {randomUUID as uuid,createHash} from 'node:crypto';
import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import { createInterface } from "node:readline";
let DB = database();
const objects = new Map();
const BUCKET = {
  async put(k,v){objects.set(k,Buffer.from(v))},
  async get(k){return objects.has(k)?new Response(objects.get(k)):null},
  async delete(keys){for(const k of keys)objects.delete(k)}
};
const q=s=>DB.raw.prepare(s),origin="https://local.ne3xs.test";
async function post(w,path,body,k=uuid(),pause=false){
 const r=await api(new Request(origin+'/api/'+path,{method:'POST',headers:{Origin:origin,cookie:'__Host-ne3xs='+w.token,'X-NE3XS-Client':'1','Content-Type':'application/json','Idempotency-Key':k},body:JSON.stringify(body)}),{DB,FF_EMP_MUTATIONS_PAUSED:String(pause)});
 return {status:r.status,...await r.json()};
}

function session(id){
 const token=uuid();
 q("insert into sessions values(?,?,unixepoch()+600)").run(createHash('sha256').update(token).digest('hex'),id);
 return {id,token};
}
console.info=console.error;
for await (let line of createInterface({ input: process.stdin })) {
  if(line==="incoming"){
 const id=uuid(),p=q("select id from prompts order by rowid limit 1").get().id;
 q("insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,'answer',0)").run(id);
 q("insert or ignore into assignments values(?,?,?,unixepoch(),0)").run(p,id,uuid());
 const r=await post(session(id),'reply',{p,body:'水筒と本を持っていきます。',ask:0});
 console.log(JSON.stringify(r.status));continue}
  if(line==="earn"){
 const a=session(q("select id from users order by rowid limit 1").get().id);
 for(let i=0;i<9;i++){
 const id=uuid(),p=uuid();
 q("insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,'ask',0)").run(id);
 q("insert into prompts values(?,?,?,'[]','ja','','adaptive',10,0,unixepoch(),unixepoch()+600,0)").run(p,id,'質問'+i);
 q("insert or ignore into assignments values(?,?,?,unixepoch(),0)").run(p,a.id,uuid());
 const r=await post(a,'reply',{p,body:'回答例'+i,ask:0});
 const o=await post(session(id),'viewed',{r:r.id});
 if(r.status!==200||o.status!==200)throw Error(JSON.stringify([r,o]));
 q('update prompts set closed=1 where id=?').run(p)
 }
 console.log('9');continue}
  if(line==="status"){console.log(JSON.stringify(DB.raw.prepare("select id,(select count(*) from prompts where u=users.id) asks,(select sum(delta_micro_emp) from ledger_entries where account=users.id) money from users order by rowid").all()));continue}
  if(line==="targets"){
    const get=s=>DB.raw.prepare(s).all().map(x=>x.body);
    console.log(JSON.stringify([
      get("select body from responses r join movements m on r.id=m.r and r.u=m.dst where m.kind='tip' and m.amount=1000000"),
      get("select body from responses r join reports m on r.u=m.v and r.body=m.snapshot"),
      get("select body from responses r join blocks b on b.v=r.u")
    ]));continue
  }
  if(line==="charges"){console.log(JSON.stringify(DB.raw.prepare("select count(*) n from movements where dst='sink'").get().n));continue}
  if(line==="awards"){console.log(JSON.stringify(DB.raw.prepare("select count(*) n from movements where kind='view_reward'").get().n));continue}
  if(line==="audit"){console.log(JSON.stringify(["users","users where active=1","keys","sessions"].map(t=>DB.raw.prepare("select count(*) n from "+t).get().n)));continue}
  if(line==="files"){console.log(JSON.stringify({objects:objects.size,rows:DB.raw.prepare("select count(*) n from post_media").get().n}));continue}
  const { url, headers, method, body, binary } = JSON.parse(line);
  const res = await api(
    new Request(url, { method, headers, body: binary ? Buffer.from(binary,"base64") : body ?? undefined }),
    { DB, BUCKET },
  );
  console.log(
    JSON.stringify({
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: binary !== undefined ? Buffer.from(await res.arrayBuffer()).toString("base64") : await res.text(),
    }),
  );
}
