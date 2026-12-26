import { api, reward, tokens } from "../nexus/api.mjs";
import { fixed,policy } from "../nexus/headroom.mjs";
let current=fixed;
const headroom={enter(){},leave(){},read(){return current}};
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
    { DB,headroom },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = (w) => call(w, "sync/events");
// A speed boost is a ceiling on a priority placement, not a purchase of
// extra answers. With no competitors the placement is never billed.
const prompt={body:"A question",lang:"ja",context:[],tag:"",n:3,kind:"adaptive",
  priority:1,fee:3,goal:"speed",boostFee:1,bounty:0,days:1};
current=policy(.95);
assert.deepEqual((await sync(a)).boostPrices,[0,1,1]);
assert.equal((await call(a,"prompt",{...prompt,boostFee:0})).error,"PRICE_CHANGED");
assert.equal((await sync(a)).balance,10*M);
current=policy(.1);
const key=id(),post=await call(a,"prompt",prompt,key);
assert.equal(post.status,200);
assert.equal((await sync(a)).balance,7*M);
current=policy(.96);
assert.deepEqual(await call(a,"prompt",prompt,key),post);
assert.equal((await sync(a)).balance,7*M);
assert.equal((await call(a,"prompt",{...prompt,goal:"more"})).error,"INVALID_INPUT");
assert.equal((await call(a,"prompt",{...prompt,goal:"metered"})).error,"INVALID_INPUT");
assert.equal((await call(a,"prompt",{...prompt,fee:0})).error,"PRICE_CHANGED");
assert.equal((await sync(a)).balance,7*M);
assert.equal(q("select count(*) n from movements where p=? and kind='priority_slot'").get(post.id).n,0);
assert.equal(q("select n from limits where k=?").get("award:"+post.id).n,3);
console.log("PASS price ceiling, ordinary fee, replay, no charge or extra reward for unused priority");
current=fixed;
const pending=post.id;
const second=await call(a,"prompt",{...prompt,priority:2});
assert.equal(second.status,200);
const answered=second.id;
assert.equal((await sync(a)).balance,4*M);
q("delete from assignments where p in (?,?)").run(pending,answered);
for(const [i,w] of [b,c,d].entries())
 q("insert into assignments values(?,?,?,unixepoch(),0)").run(pending,w.u,"B00"+i);
q("insert into assignments values(?,?,?,unixepoch(),0)").run(answered,b.u,"B999");
q("insert into responses values(?,?,?,'answer',unixepoch(),null,0)").run(id(),answered,b.u);
const viewers=[];
for(let j=0;j<3;j++){
 const u=id(),token=id();
 viewers.push({u,token});
 q("insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,'answer',unixepoch()-6)").run(u);
 q("insert into sessions values(?,?,unixepoch()+600)").run(createHash("sha256").update(token).digest("hex"),u);
}
const feeds=await Promise.all(viewers.map(sync));
assert(feeds.every(v=>v.status===200));
const extra=q("select count(*) n from assignments where p=? and u<>?").get(answered,b.u).n;
assert.equal(extra,2);
assert.equal(q("select count(*) n from responses where p=?").get(pending).n,0);
console.log("PASS 3 idle viewers, one pending question, two extra offers");
