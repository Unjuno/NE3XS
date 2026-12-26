// Run from the project root with: node tests/qa/dispatch.mjs [other-checkout]
// Exercise the real prompt handler. Inspect delivery before any sync or heartbeat.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { checkpoint, migrateSQLite } from "./schema.mjs";
import test from "node:test";
import { pathToFileURL } from "node:url";

process.chdir(process.argv[2] ?? ".");
const root = pathToFileURL(process.cwd() + "/");
const { database } = await import(new URL("tests/db.mjs", root));
const { api } = await import(new URL("nexus/api.mjs", root));

function setup(t) {
  // Pin the starting schema because the fixtures differ between checkouts.
  const DB = migrateSQLite(database(null, checkpoint));
  const { raw } = DB;
  t.after(() => raw.close());
  const [owner, other] = Array.from({length: 9}, (_, i) => {
    const id = randomUUID();
    raw.prepare(`insert into users(id,created,age,mode,lang,seen,cap)
      values(?,unixepoch()-200000,1,?,'ja',unixepoch(),1)`).run(id, i < 2 ? "ask" : "answer");
    return id;
  });
  const token = randomUUID();
  raw.prepare("insert into sessions values(?,?,unixepoch()+600)")
    .run(createHash("sha256").update(token).digest("hex"), owner);
  return { DB, other, token };
}

// Reproduce a time-of-check race without relying on timers or random candidate
// order. Between planning and the guarded SQL write, the selected users leave.
function withdrawFirstBatch(DB, concurrentOwner) {
  const prepare = DB.prepare;
  const departed = new Set();
  DB.prepare = sql => {
    const statement = prepare(sql);
    if (!/insert or ignore into assignments/i.test(sql)) return statement;
    const bind = statement.bind.bind(statement);
    statement.bind = (...values) => {
      const payload = values.find(v => typeof v === "string" && v.startsWith("[["));
      if (payload && departed.size && concurrentOwner) {
        // A second worker fills the first reserve inbox after the recheck.
        // It has room in its queue but is no longer an idle reader.
        const [[id]]=JSON.parse(payload);
        const otherPrompt=randomUUID();
        DB.raw.prepare(`insert into prompts values(?,?,'other','[]','ja','','adaptive',10,0,
          unixepoch(),unixepoch()+600,0)`).run(otherPrompt,concurrentOwner);
        DB.raw.prepare("insert into assignments values(?,?,?,unixepoch(),0)").run(otherPrompt,id,"other");
        concurrentOwner=null;
      }
      if (payload && !departed.size) {
        for (const [id] of JSON.parse(payload)) {
          DB.raw.prepare("update users set mode='idle' where id=? and mode='answer'").run(id);
          departed.add(id);
        }
      }
      return bind(...values);
    };
    return statement;
  };
  return departed;
}

for (const [name, pending, race, expected, scenario] of [
  ["no backlog uses all three first offers", null, false, 3],
  ["an English backlog does not restrict Japanese-only responders", "en", false, 3],
  ["a bilingual pool preserves capacity for English", "en", false, 1, "bilingual"],
  ["a stale empty live directory falls back to connected users", null, false, 3, "stale"],
  ["another Japanese question reserves the remaining responders", "ja", false, 1],
  ["parallel fallbacks choose distinct idle inboxes", null, true, 1, "concurrent"],
  ["fresh recipients replace a fully withdrawn first batch immediately", null, true, 1],
]) {
  test(name, async t => {
    const { DB, other, token } = setup(t);
    const { raw } = DB;
    if(scenario==="bilingual")raw.exec("update users set lang='ja,en' where mode='answer'");
    const hub=scenario==="stale" ? {
      matcher:{width:16,pick:()=>[]}, notify(){},
      online:new Set(raw.prepare("select id from users where mode='answer'").all().map(x=>x.id))
    } : undefined;
    const queued = randomUUID();
    if (pending)
      raw.prepare(`insert into prompts values(?,?,'pending','[]',?,'','adaptive',10,0,
        unixepoch()-10,unixepoch()+600,0)`).run(queued, other, pending);
    if(scenario==="concurrent")raw.exec("update users set cap=5");
    const departed = race ? withdrawFirstBatch(DB,scenario==="concurrent"?other:null) : new Set();
    const origin = "https://example.org";
    const response = await api(new Request(origin + "/api/prompt", {
      method: "POST",
      headers: {
        Origin: origin, cookie: "__Host-ne3xs=" + token, "X-NE3XS-Client": "1",
        "Content-Type": "application/json", "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        body: "おすすめの本は？", lang: "ja", tag: "", kind: "adaptive",
        n: 3, priority: 0, fee: 0, bounty: 0, days: 1, context: [],
      }),
    }), { DB, hub });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    if (race) assert.equal(departed.size, 3, "lost the originally selected three responders");
    const recipients = raw.prepare(`select a.u,u.mode from assignments a join users u on u.id=a.u
      where a.p=? and a.skip=0`).all(result.id);
    assert.equal(recipients.length, expected, "immediate deliveries");
    if(scenario==="concurrent"){
      assert.equal(raw.prepare("select count(distinct u) n from assignments").get().n,2);
    }
    assert.equal(new Set(recipients.map(r => r.u)).size, expected);
    assert.ok(recipients.every(r => r.mode === "answer" && !departed.has(r.u)));
    const backlog = raw.prepare("select pending from waiting_first").all().map(r => r.pending);
    assert.deepEqual(backlog, pending ? [queued] : []);
  });
}

const { plan } = await import(new URL("nexus/window-match.mjs", root));

test("all 512 three-by-three eligibility graphs use the most distinct inboxes", () => {
  const candidates = [0,1,2].map(id=>({id,busy:0,cap:3}));
  for(let mask=0; mask<512; mask++){
    const rows = candidates.map((_,i)=>({
      fan:1, priority:0, edges:candidates.filter(c=>mask & (1 << (3*i+c.id)))
    }));
    const picked=plan(rows);
    let best=0;
    for(const a of [null,...rows[0].edges])
      for(const b of [null,...rows[1].edges])
        for(const c of [null,...rows[2].edges])
          best=Math.max(best,new Set([a,b,c].filter(Boolean)).size);
    assert.equal(new Set(picked.flat()).size,best);
    for(const [i,r] of rows.entries()){
      assert.equal(picked[i].length,+!!r.edges.length);
      if(r.edges.length)assert.ok(r.edges.some(c=>c.id===picked[i][0]));
    }
  }
});

test("later waves spread out before reusing available capacity", () => {
  const edges=Array.from({length:9},(_,id)=>({id,busy:0,cap:3}));
  const picks=plan(Array.from({length:3},()=>({fan:3,priority:0,edges})));
  assert.equal(new Set(picks.flat()).size,9);
  const limited=plan(Array.from({length:4},()=>({
    fan:3,priority:0,edges:[{id:0,busy:1,cap:3},{id:1,busy:1,cap:1}]
  })));
  assert.deepEqual(limited.flat(),[0,0]);
});

for (const [state, defer] of [
  ["full",true],["skipped",false],["answered",false],["old",false],["renew",false]
]) test("empty inbox heartbeat with " + state + " wave", async t=>{
  const {DB,other}=setup(t);
  const {raw}=DB;
  const [viewer,...people]=raw.prepare("select id from users where mode='answer'").all().map(r=>r.id);
  const token=randomUUID(), p=randomUUID();
  raw.prepare("insert into sessions values(?,?,unixepoch()+600)")
    .run(createHash("sha256").update(token).digest("hex"), viewer);
  raw.prepare("update users set seen=unixepoch()-? where id=?").run(state==="renew"?12:6,viewer);
  raw.prepare("insert or replace into config values('gc',unixepoch()+600)").run();
  raw.prepare(`insert into prompts values(?,?,'pending','[]','ja','','adaptive',10,0,
    unixepoch()-?,unixepoch()+600,0)`).run(p,other,state==="old"?17:1);
  for(const [i,u] of people.slice(0,3).entries()){
    raw.prepare("insert into assignments values(?,?,?,unixepoch(),0)").run(p,u,"person"+i);
  }
  if(state==="skipped")raw.prepare("update assignments set skip=1 where p=? and u=?").run(p,people[2]);
  if(state==="answered")raw.prepare("insert into responses values(?,?,?,'answer',unixepoch(),null,0)").run(randomUUID(),p,people[0]);
  const seen=()=>raw.prepare("select seen from users where id=?").get(viewer).seen;
  const before=seen();
  const res=await api(new Request("https://example.org/api/sync/events",{
    headers:{cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1","X-NE3XS-UI":"simple"}
  }),{DB});
  assert.equal(res.status,200);
  const data=await res.json();
  assert.equal(seen()===before,defer,"one tick may be deferred only for complete, fresh waves");
  if(defer)assert.deepEqual(data.prompts,[]);
  if(state==="skipped")assert.equal(raw.prepare("select count(*) n from assignments where p=? and skip=0").get(p).n,3);
});
