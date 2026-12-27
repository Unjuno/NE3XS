// CLOUDFLARE_CF_FETCH_ENABLED=false node tests/qa/language-pool.mjs [other-checkout]
// Real prompt and sweep statements on local D1. No sockets or simulated people.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cpus } from "node:os";
import { pathToFileURL } from "node:url";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

process.chdir(process.argv[2] ?? ".");
const { api } = await import(new URL("nexus/api.mjs",pathToFileURL(process.cwd()+"/")));
const { db, mf } = await fixture(checkpoint);
try {
  await migrateD1(db);
  const q = (s,...v) => db.prepare(s).bind(...v);
  const token=randomUUID(), owner=randomUUID(), origin="https://example.org";
  const uid=n=>n.toString(16).padStart(8,"0")+"-0000-4000-8000-000000000000";
  await db.batch([
    q("insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,'ask',unixepoch())",owner),
    q("insert into sessions values(?,?,unixepoch()+600)",createHash("sha256").update(token).digest("hex"),owner),
    q("insert or replace into config values('gc',unixepoch()+600)"),
  ]);
  // Capture the actual statements and their arguments, not a simplified SQL model.
  const captured={};
  const DB={batch:db.batch.bind(db),prepare(text){
    const key=text.includes("from shortlist as users")?"sample":
      text.includes("with available_users as not materialized")?"sweep":null;
    if(!key)return db.prepare(text);
    return {bind(...args){
      captured[key]??={text,args};
      return q(text,...args);
    }};
  }};
  async function request(path,body){
    const r=await api(new Request(origin+"/api/"+path,{
      headers:{Origin:origin,cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1",
        "X-NE3XS-UI":"simple","Content-Type":"application/json","Idempotency-Key":randomUUID()},
      method:body?"POST":"GET",body:JSON.stringify(body)
    }),{DB});
    const data=await r.json();
    assert.equal(r.status,200,JSON.stringify(data));
    return data;
  }
  const root=await request("prompt",{body:"おすすめの本は？",lang:"ja",tag:"",kind:"adaptive",
    n:3,priority:0,fee:0,bounty:0,days:1,context:[]});
  // Capture a global sweep cheaply, without timing account creation or other sync work.
  await db.batch([
    q("update users set seen=0 where id=?",owner),
    q("insert into users(id,created,age,mode,lang,seen) values(?,unixepoch()-200000,1,'answer','en',unixepoch())",uid(1))
  ]);
  await request("sync/events");
  assert.ok(captured.sweep && captured.sample);
  for(let i=2;i<=99999;i+=5000){
    await q(`with recursive ids(n) as (select ? union all select n+1 from ids where n<?)
      insert into users(id,created,age,mode,lang,seen,cap)
      select printf('%08x-0000-4000-8000-000000000000',n),unixepoch()-200000,1,'answer',
        case when n%100=0 then 'en,ja' when n%50=0 then 'ja' else 'en' end,unixepoch(),1 from ids`,
        i,Math.min(i+4999,99999)).run();
  }
  const recent=Math.floor(Date.now()/1000);
  await db.batch([
    q("update users set seen=? where mode='answer'",recent),
    q(`with recursive ids(n) as (select 1 union all select n+1 from ids where n<20)
      insert into prompts select 'missing-'||n,?,'pending','[]','fr','','adaptive',10,0,?,?+600,0 from ids`,owner,recent,recent),
  ]);
  const {sample,sweep}=captured;
  const samples=[],sweeps=[];
  for(const pivot of [100,4999,99950]){
    const res=await q(sample.text,uid(pivot),uid(pivot),...sample.args.slice(2)).all();
    samples.push(res.meta.rows_read);
    assert.equal(new Set(res.results.map(c=>c.id)).size,16);
    assert(res.results.every(c=>c.lang.split(",").includes("ja")));
    const pool=await q(sweep.text,...sweep.args).all();
    sweeps.push(pool.meta.rows_read);
    assert.deepEqual(pool.results.map(p=>p.id),[root.id]);
  }
  console.log({cpu:cpus()[0].model,node:process.version,samples,sweeps});
  // An unavailable language must re-enter the next sweep as soon as supply changes.
  await q("update users set lang='en,fr' where id=?",uid(1)).run();
  const restored=await q(sweep.text,...sweep.args).all();
  assert(restored.results.some(p=>p.lang==="fr"));
  // Keep a single bilingual reader beyond the full ID probe and make sure
  // the fallback retains them. A skipped or unavailable language is never cached.
  await q("update users set lang='en' where lang like '%ja%' and id<>?",uid(90000)).run();
  const rare=await q(sample.text,uid(100),uid(100),...sample.args.slice(2)).all();
  assert.deepEqual(rare.results.map(c=>c.id),[uid(90000)]);
  if(!process.argv[2]){
    assert(Math.max(...samples)<3000,"avoid scanning every active responder for a 2% language");
    assert(Math.max(...sweeps)<300000,"avoid repeating the supply scan for every question");
  }
} finally { await mf.dispose(); }
