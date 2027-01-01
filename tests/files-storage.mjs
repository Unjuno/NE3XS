import { singleWorker } from "./worker-options.mjs";
import {Miniflare} from "miniflare";
import {api} from "../nexus/api.mjs";
import {sweepMedia} from "../nexus/post-media.mjs";
import {database} from "./db.mjs";
import assert from "node:assert/strict";
import {randomUUID as id,createHash} from "node:crypto";
const mf=new Miniflare(singleWorker({modules:true,cf:false,host:"127.0.0.1",outboundService:()=>new Response(null,{status:403}),
 script:"export default {fetch(){return new Response(null,{status:404})}}",d1Databases:["DB"],r2Buckets:["BUCKET"]}));
try{
const DB=await mf.getD1Database("DB"),BUCKET=await mf.getR2Bucket("BUCKET");
const seed=database().raw;
const schema=seed.prepare("select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by rowid").all();
for(const type of ["TABLE","INDEX","VIEW","TRIGGER"]){
  const ddl=schema.filter(r=>new RegExp("^CREATE (UNIQUE )?"+type,"i").test(r.sql));
  for(let i=0;i<ddl.length;i+=25)await DB.batch(ddl.slice(i,i+25).map(r=>DB.prepare(r.sql)));
}
const run=(s,...args)=>DB.prepare(s).bind(...args).run();
for(const row of seed.prepare("select * from config").all())await run("insert into config values(?,?)",...Object.values(row));
const tokens=[id(),id(),id()], users=tokens.map(()=>id());
for(const [i,user] of users.entries()){
 await run("insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,?,unixepoch())",user,i===1?"answer":"ask");
 await run("insert into sessions values(?,?,unixepoch()+600)",createHash("sha256").update(tokens[i]).digest("hex"),user);
 await run("insert into movements values(?,'mint',?,10000000,'grant',null,null,unixepoch(),null)",id(),user);
}
const call=(i,path,body,parts,key=id())=>api(new Request('https://example.org/api/'+path,{
 headers:{cookie:'__Host-ne3xs='+tokens[i],'X-NE3XS-Client':'1',Origin:'https://example.org','Idempotency-Key':key,
 'Content-Type':parts?'application/octet-stream':'application/json','X-NE3XS-Parts':parts||''},method:body?'POST':'GET',body:parts?body:JSON.stringify(body)}),{DB,BUCKET});
const clip=Buffer.alloc(46);
[0x46464952,38,0x45564157,0x20746d66,16,65537,16000,32000,1048578,0x61746164,2].forEach((n,i)=>clip.writeUInt32LE(n,i*4));
assert.equal((await call(0,'upload',Buffer.alloc(100),'100')).status,400);
assert.equal((await call(0,'upload',Buffer.alloc(276),'46,46,46,46,46,46')).status,413);
const pack=await (await call(0,'upload',clip,'46')).json();
assert.equal(pack.kinds,"a",JSON.stringify(pack));
const file=(await BUCKET.list()).objects[0];
assert.notDeepEqual(Buffer.from(await (await BUCKET.get(file.key)).arrayBuffer()),clip);
const payload={fee:3,body:"何が聴こえますか？",lang:"ja",tag:"",kind:"adaptive",context:[],bounty:0,priority:0,n:3,days:1,bundle:pack.token};
assert.equal((await call(2,'prompt',payload)).status,409);
const key=id(),p=await (await call(0,'prompt',payload,null,key)).json();
assert.ok(p.id,JSON.stringify(p));
assert.equal((await (await call(0,'prompt',payload,null,key)).json()).id,p.id);
assert.equal((await call(0,'prompt',payload)).status,409);
const path='files?post='+p.id+'&slot=0';
assert.equal((await call(2,path)).status,404);
const got=await call(1,path);
assert.equal(got.status,200);
assert.deepEqual(Buffer.from(await got.arrayBuffer()),clip);
await run("insert into blocks values(?,?)",users[1],users[0]);
assert.equal((await call(1,path)).status,404);
await run("update post_media set expires=unixepoch()-1 where post=?",p.id);
assert.equal((await call(0,path)).status,404);
await sweepMedia({DB,BUCKET});
assert.equal((await BUCKET.list()).objects.length,0);
console.log("PASS D1/R2: formats, count, ciphertext, atomic ownership, retry, ACL, expiry, cleanup");
}finally{await mf.dispose()}
