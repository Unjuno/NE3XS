import { api, reward, tokens } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
import {checkpoint,migrateSQLite} from "./qa/schema.mjs";
const DB = migrateSQLite(database(null,checkpoint)),
  q = (s) => DB.raw.prepare(s),
  M = 1e6,
  now = Math.floor(Date.now() / 1000);
const persons = [];
for (let i = 0; i < 4; i++) {
  const u = id(),
    token = id();
  persons.push({ u, token });
  q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
    u,
    i === 3 ? now : now - 200000,
    i === 1 ? "answer" : "ask",
    0,
  );
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
  ).run(id(), u, now);
}
const [a, b, c, d] = persons;
async function call(
  who,
  path,
  body,
  key = id(),
  origin = "https://example.org",
) {
  let r = await api(
    new Request("https://example.org/api/" + path, {
      headers: {
        cookie: "__Host-ne3xs=" + who.token,
        "X-NE3XS-Client": "1",
        "content-type": "application/json",
        Origin: origin,
        "Idempotency-Key": key,
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    }),
    { DB },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = (w) => call(w, "sync/events");
for(const w of [b,c,d])q("update users set mode='answer',seen=unixepoch() where id=?").run(w.u);
const root=(await call(a,'prompt',{body:'複数の意見を聞きたいです',lang:'ja',tag:'travel',fee:3,kind:'adaptive',context:[],bounty:0,priority:0,n:3,days:1})).id;
q("update users set seen=0 where id=?").run(a.u);
await sync(a);
assert.equal(q("select count(*) n from assignments where p=?").get(root).n,3);
for(const [i,w] of [b,c,d].entries()){
 const p=(await sync(w)).prompts.find(p=>p.id===root);
 assert(p && (!p.covered || p.extraUntil>now));
 assert.equal((await call(w,'reply',{p:root,body:'別の観点からの回答です'+i,ask:0})).status,200);
}
const state=await sync(a);
assert.equal(state.replies.filter(r=>r.p===root).length,3);
assert(!state.prompts.find(p=>p.id===root).extraUntil);
assert(!(await sync(b)).prompts.find(p=>p.id===root).extraUntil);
console.log('PASS 3 distinct replies to one adaptive prompt');
const spare=[];
for(let i=0;i<12;i++){
 const u=id(),token=id();
 spare.push({u,token});
 q("insert into users(id,created,age,mode,seen) values(?,?,1,'answer',unixepoch())").run(u,now-200000);
 q('insert into sessions values(?,?,?)').run(createHash("sha256").update(token).digest("hex"),u,now+600);
}
q('update responses set at=unixepoch()-1200 where p=?').run(root);
for(const w of spare.slice(0,2)){
 q("update users set seen=unixepoch()-6 where id=?").run(w.u);
 const item=(await sync(w)).prompts.find(x=>x.id===root);
 assert(item?.extraUntil>now);
 assert.equal((await call(w,'reply',{p:root,body:'distinct later response',ask:0})).status,200);
}
assert.equal(q('select count(distinct u) n from responses where p=?').get(root).n,5);
q("update users set seen=unixepoch()-6 where id=?").run(spare[2].u);
assert((await sync(spare[2])).prompts.some(x=>x.id===root));
assert.equal((await call(spare[2],'reply',{p:root,body:'sixth response',ask:0})).status,200);
assert.equal(q('select count(distinct u) n from responses where p=?').get(root).n,6);
assert.equal(q('select n from limits where k=?').get('award:'+root).n,3);
console.log('PASS 6 distinct voices, 20-minute simulated age, 3 reward slots');
import {answerGoal} from '../nexus/api.mjs';
assert.deepEqual([[0,0],[1,4],[2,1],[3,0],[6,0],[12,0],[96,16]].map(x=>answerGoal(...x)),[1,1,2,3,4,5,3]);
console.log("PASS demand protection and adaptive targets");
