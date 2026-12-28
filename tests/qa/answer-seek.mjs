// Compare actual shortlist SQL against a sparse responder population on local D1.
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {fixture} from "../fixture85.mjs";
import {checkpoint,migrateD1} from "./schema.mjs";
const baseline=process.argv[2];
const {db,mf}=await fixture(checkpoint);
try{
  await migrateD1(db);
  const q=(s,...v)=>db.prepare(s).bind(...v);
  const statements=[];
  for(const dir of [baseline,"."].filter(Boolean)){
    const owner=randomUUID(),token=randomUUID();
    await db.batch([
    q("insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,'ask',unixepoch())",owner),
    q("insert into sessions values(?,?,unixepoch()+600)",createHash("sha256").update(token).digest("hex"),owner),
    q("insert or replace into config values('gc',unixepoch()+600)")
  ]);
    const {api}=await import(pathToFileURL(resolve(dir,"nexus/api.mjs")));
    let captured;
    const DB={batch:db.batch.bind(db),prepare(text){
      if(!text.includes("from shortlist as users"))return db.prepare(text);
      return {bind(...args){captured??={text,args};return q(text,...args)}};
    }};
    const r=await api(new Request("https://example.org/api/prompt",{method:"POST",headers:{
      Origin:"https://example.org",cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1",
      "X-NE3XS-UI":"simple","Content-Type":"application/json","Idempotency-Key":randomUUID()
    },body:JSON.stringify({body:"test",lang:"ja",tag:"",kind:"adaptive",n:3,priority:0,fee:0,bounty:0,days:1,context:[]})}),{DB});
    assert.equal(r.status,200,await r.text());
    assert(captured);statements.push(captured);
  }
  for(let i=1;i<=99998;i+=5000)
    await q(`with recursive ids(n) as (select ? union all select n+1 from ids where n<?)
      insert into users(id,created,age,mode,lang,seen,cap)
      select printf('%08x-0000-4000-8000-000000000000',n),unixepoch()-200000,1,
      case when n%100=0 then 'answer' else 'ask' end,'ja',unixepoch(),1 from ids`,i,Math.min(i+4999,99998)).run();
  const id=n=>n.toString(16).padStart(8,"0")+"-0000-4000-8000-000000000000";
  const results=[];
  for(const {text,args} of statements){
    const reads=[];
    for(const pivot of [100,4999,99950]){
      const result=await q(text,id(pivot),id(pivot),...args.slice(2)).all();
      assert.equal(result.results.length,16);
      assert(result.results.every(r=>parseInt(r.id.slice(0,8),16)%100===0));
      reads.push(result.meta.rows_read);
    }
    results.push(reads);
  }
  console.log(JSON.stringify({accounts:99998+statements.length,answerers:999,rowsRead:results}));
  assert(Math.max(...results.at(-1))<3000,"seek must remain bounded for this population");
}finally{await mf.dispose()}
