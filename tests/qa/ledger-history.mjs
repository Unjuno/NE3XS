// Replay identical long ledgers through authenticated sync on local D1.
// Pass the previous checkout for a matched comparison. No deployments.
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";
import { measureBinding } from "../../nexus/diagnostic.mjs";

test("sync preserves signed history, ties and latest 25 on long EMP ledgers",async t=>{
  const {db,mf}=await fixture(checkpoint);
  t.after(()=>mf.dispose());
  await migrateD1(db);
  const q=(s,...a)=>db.prepare(s).bind(...a);
  const loaded=[];
  for(const dir of [process.argv[2],"."].filter(Boolean)){
    const {api}=await import(pathToFileURL(resolve(dir,"nexus/api.mjs")));
    loaded.push(api);
  }
  const now=Math.floor(Date.now()/1000);
  await q("insert or replace into secrets values('alias',?)",randomUUID()).run();
  const sizes=[0,1,24,25,26,1000,10000];
  for(const [size,group] of [...sizes.map(size=>[size,30]),[1000,1000],[1000,1]]){
    const who=randomUUID(),token=randomUUID(),peer=randomUUID();
    await db.batch([
      q("insert into users(id,created,age,mode,seen) values(?,?-200000,1,'ask',?)",who,now,now),
      q("insert into sessions values(?,?,?+600)",createHash("sha256").update(token).digest("hex"),who,now)
    ]);
    // Alternate credits and debits. A tied tail (>25 rows) tests ID ordering.
    if(size)for(let start=1;start<=size;start+=500){
      await q(`with recursive seq(i) as (select ? union all select i+1 from seq where i<?)
        insert into movements select ?||printf('%06d',i),
        case when i%2 then 'mint' else ? end,case when i%2 then ? else ? end,
        case when i%2 then 100000+i else i end,'fixture',null,null,
        ?-cast((?-i)/? as integer),null from seq`,start,Math.min(size,start+499),
        who,who,who,peer,now,size,group).run();
    }
    const {results:expected}=await q(`select kind,at,case when dst=? then amount else -amount end delta
      from movements where (src=? and src!='mint') or dst=? order by at desc,id desc limit 25`,who,who,who).all();
    const reads=[];
    for(const api of loaded){
      const meter=measureBinding(db,"http");
      const res=await api(new Request("https://example.org/api/sync/events",{
        headers:{cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1"}
      }),{DB:meter.DB});
      const state=await res.json();
      assert.equal(res.status,200,JSON.stringify(state));
      assert.deepEqual(state.history,expected);
      assert.equal(state.balance,(await q("select coalesce(sum(delta_micro_emp),0) b from ledger_entries where account=?",who).first()).b);
      assert(meter.report().complete);
      reads.push(meter.report().rowsRead);
    }
    console.log(JSON.stringify({size,group,reads}));
    if(size>=1000 && group<=30)assert(reads.at(-1)<250,"history must use ordered index reads on this workload");
  }
});
