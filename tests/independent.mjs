import { api, reward, tokens } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
const DB = database(),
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
q("update users set mode='answer',seen=unixepoch(),created=unixepoch()-200000 where id!=?").run(a.u);
const body={body:'休日の朝、気分を変えるなら何をする？',lang:'ja',tag:'travel',kind:'adaptive',context:[],bounty:0,priority:0,n:3,days:1};
const {id:p}=await call(a,'prompt',body);
assert.equal(q("select count(*) n from assignments").get().n,3);
const reply={p,body:'川沿いを散歩して、朝の光を浴びます。',ask:0};
const race=await Promise.all([call(b,'reply',reply),call(b,'reply',reply)]);
assert.deepEqual(race.map(x=>x.status).sort(),[200,409]);
for(const w of [c,d])assert.equal((await call(w,'reply',reply)).status,200);
assert.equal((await sync(a)).replies.length,3);
assert.equal((await sync(b)).replies.length,1);
const r=q('select id from responses where u=?').get(b.u).id;
q("update users set created=unixepoch() where id=?").run(a.u);
const transfer=()=>call(a,'tip',{r,amount:1},r);
assert.equal((await transfer()).status,200);
assert.equal((await transfer()).status,200);
assert.equal((await call(a,'tip',{r,amount:1})).status,409);
assert.equal(q("select sum(amount) n from movements where kind='tip'").get().n,M);
for(const [op,args] of [['prompt',{...body,context:[r],parent:p}],['rate',{r,score:1}],['opinion',{p}],['tip',{r,amount:2}]]) {
 const res=await call(a,op,args);
 assert.ok(res.status>=400&&res.status<500,JSON.stringify(res));
}
console.log('PASS independent answers, privacy, retry and duplicate guards, retired actions');
const restored=await sync(a);
assert.equal(restored.balance,9*M);
assert.deepEqual(restored.replies.filter(x=>x.tipped).map(x=>x.id),[r]);
assert.equal((await sync(b)).replies[0].tipped,0);
assert.equal((await sync(b)).balance,11*M);
const other=q("select id from responses where u=?").get(c.u).id;
assert.ok((await call(d,'tip',{r:other,amount:1})).status>=400);
assert.equal(q("select count(*) n from movements where kind='utility'").get().n,0);
// Simulate a contract that predates v68, without re-enabling creation.
const old=(await call(a,'prompt',{...body,body:"以前の質問の精算テスト"})).id;
q("insert into metered_extra values(?)").run(old);
for(const w of [b,c])assert.equal((await call(w,'reply',{...reply,p:old})).status,200);
assert.equal(q("select sum(amount) n from movements where p=? and kind in ('utility','extra_share')").get(old).n,M);
console.log("PASS balances, recipient isolation and legacy settlement");
