// The normal second-wave pull ranks several open, covered prompts on a heartbeat.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { api, extraRaceSQL, unifiedRaceSQL } from "../../nexus/api.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

test("second wave ranks multiple unequal tags and commits only one invitation", async t => {
  const DB = migrateSQLite(database(null, checkpoint));
  const { raw } = DB;
  t.after(() => raw.close());
  const run = (q,...args) => raw.prepare(q).run(...args);
  const [owner, first, next, spare] = Array.from({length:4},()=>randomUUID());
  for(const id of [owner,first,next,spare])
    run("insert into users(id,created,age,mode,seen,tags) values(?,unixepoch()-200000,1,?,unixepoch()-6,?)",
      id, id===owner?"ask":"answer", id===next?"books,travel":"");
  const token=randomUUID();
  run("insert into sessions values(?,?,unixepoch()+600)",createHash("sha256").update(token).digest("hex"),next);
  run("insert or replace into config values('gc',unixepoch()+600)");
  for(const tag of ["sports","Books"]){
    const p=randomUUID();
    run("insert into prompts values(?,?,'post','[]','ja',?,'adaptive',3,0,unixepoch()-30,unixepoch()+600,0)",p,owner,tag);
    run("insert into assignments values(?,?,?,unixepoch()-25,0)",p,first,"assigned");
    run("insert into responses values(?,?,?,'reply',unixepoch()-15,null,0)",randomUUID(),p,first);
  }
  const res=await api(new Request("https://example.org/api/sync/events",{
    headers:{cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1"}
  }),{DB});
  const data=await res.json();
  assert.equal(res.status,200,JSON.stringify(data));
  assert.deepEqual(data.prompts.map(p=>p.tag),["Books"]);
  assert.equal(raw.prepare("select count(*) n from assignments where u=?").get(next).n,1);
  assert.deepEqual(data.replies,[]);
});

test("bounded second-wave count preserves every weight and ignores repeated authors", t => {
  const {raw} = migrateSQLite(database(null, checkpoint));
  t.after(() => raw.close());
  const now = Math.floor(Date.now()/1000);
  raw.function("unixepoch", () => now);
  raw.function("random", () => 1234);
  const owner = randomUUID(), p = randomUUID();
  const add = raw.prepare("insert into users(id,created,age) values(?,unixepoch()-200000,1)");
  add.run(owner);
  raw.prepare("insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch()-30,unixepoch()+600,0)").run(p,owner);
  const weights = raw.prepare(`select ${extraRaceSQL} score, (${unifiedRaceSQL}) /
      case (select count(distinct u) from responses where p=prompts.id)
      when 0 then 1.0 when 1 then 0.7 when 2 then 0.4 else 0.2 end expected from prompts`);
  for (let i=0; i<30; i++) {
    const {score,expected}=weights.get();
    assert.equal(score,expected);
    const u=randomUUID();
    add.run(u);
    raw.prepare("insert into assignments values(?,?,?,unixepoch()-25,0)").run(p,u,"author"+i);
    for(let j=0; j<2; j++)
      raw.prepare("insert into responses values(?,?,?,'reply',unixepoch()-15,null,0)").run(randomUUID(),p,u);
  }
});
