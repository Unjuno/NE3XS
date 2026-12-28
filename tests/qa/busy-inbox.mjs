// Local D1, actual adaptive prompt shortlist. To compare an older checkout:
// node tests/qa/busy-inbox.mjs ../ne3xs-baseline
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {resolve} from "node:path";
import test from "node:test";
import {pathToFileURL} from "node:url";
import {fixture} from "../fixture85.mjs";
import {checkpoint,migrateD1} from "./schema.mjs";

const baseline=process.argv[2];
const {api}=await import(pathToFileURL(resolve(baseline??".","nexus/api.mjs")));
const id=n=>n.toString(16).padStart(8,"0")+"-0000-4000-8000-000000000000";

test("shortlist stops at capacity, preserves all eligible counts at caps 1–10",async t=>{
  const {db,mf}=await fixture(checkpoint);
  t.after(()=>mf.dispose());
  await migrateD1(db);
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  const owner=id(0), token=randomUUID(), origin="https://example.org";
  await db.batch([
    q("insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,'ask',unixepoch())",owner),
    q("insert into sessions values(?,?,unixepoch()+600)",createHash("sha256").update(token).digest("hex"),owner),
    q("insert or replace into config values('gc',unixepoch()+600)")
  ]);
  let shortlist;
  const DB={batch:db.batch.bind(db),prepare(text){
    if(!text.includes("from shortlist as users"))return db.prepare(text);
    return {bind(...args){
      shortlist??=pivot=>q(text,id(pivot),id(pivot),...args.slice(2)).all();
      return q(text,...args);
    }};
  }};
  const r=await api(new Request(origin+"/api/prompt",{method:"POST",headers:{
    Origin:origin,cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1",
    "Content-Type":"application/json","Idempotency-Key":randomUUID()
  },body:JSON.stringify({body:"test",lang:"ja",tag:"",kind:"adaptive",n:3,priority:0,fee:0,bounty:0,days:1,context:[]})}),{DB});
  assert.equal(r.status,200,await r.text());
  assert.ok(shortlist);
  await q(`with recursive ids(n) as (select 1 union all select n+1 from ids where n<1000)
    insert into users(id,created,age,mode,lang,seen,cap)
    select printf('%08x-0000-4000-8000-000000000000',n),unixepoch()-200000,1,'answer','ja',unixepoch(),3 from ids`).run();
  const empty=await shortlist(8);
  assert.equal(empty.results.length,16);
  assert(empty.results.every(c=>c.busy===0));
  assert(empty.meta.rows_read<200);

  // Five groups of eight responders, each with 100 old, closed questions
  // and 5 newer, open assignments. Every other responder has no work.
  for(let i=0;i<5;i++){
    const first=8+8*i, prefix="history-"+i+"-";
    await db.batch([
      q(`with recursive ids(n) as (select 1 union all select n+1 from ids where n<105)
        insert into prompts select ?||n,?,'x','[]','ja','','adaptive',10,0,unixepoch()-120+n,unixepoch()+1000,n<=100 from ids`,prefix,owner),
      q(`insert into assignments select p.id,u.id,u.id,p.created,0 from prompts p cross join users u
        where p.id like ? and u.id>=? and u.id<?`,prefix+"%",id(first),id(first+8))
    ]);
  }
  const cases=[];
  for(const cap of [1,2,3,4,5,6,7,8,9,10]){
    await q("update users set cap=? where mode='answer'",cap).run();
    const reads=[];
    for(const pivot of [8,23,34]){
      const {results,meta}=await shortlist(pivot);
      reads.push(meta.rows_read);
      const expected=Array.from({length:16},(_,i)=>id((cap<=5?48:pivot)+i));
      assert.deepEqual(results.map(c=>c.id).sort(),expected);
      for(const c of results)assert.equal(c.busy,c.id<id(48)?5:0);
    }
    cases.push({cap,reads});
    if(!baseline && cap<=5)assert(Math.max(...reads)<1000);
  }
  console.log(JSON.stringify({dense:empty.meta.rows_read,cases}));

  // Check cap-1, cap, cap+1 directly for a single respondent. Include
  // counts above a reduced cap as can happen after a mode change.
  for(let n=6;n<=11;n++){
    await db.batch([
      q("insert into prompts values(?,?,'x','[]','ja','','adaptive',10,0,unixepoch(),unixepoch()+600,0)","extra-"+n,owner),
      q("insert into assignments values(?,?,?,unixepoch(),0)","extra-"+n,id(8),"alias")
    ]);
  }
  for(let cap=10;cap>=1;cap--){
    await q("update users set cap=? where id=?",cap,id(8)).run();
    for(const busy of [cap+1,cap,cap-1]){
      await q(`update assignments set skip=1 where u=? and p in (
          select p from assignments where u=? order by at desc,rowid desc limit ?)`,id(8),id(8),11-busy).run();
      const row=(await shortlist(8)).results.find(c=>c.id===id(8));
      if(busy>=cap)assert.equal(row,undefined);
      else assert.equal(row?.busy,busy);
    }
    await q("update assignments set skip=0 where u=? and skip=1",id(8)).run();
  }
});
