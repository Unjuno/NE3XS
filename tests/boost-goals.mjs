import { api, reward, tokens } from "../nexus/api.mjs";
import { fixed,policy } from "../nexus/headroom.mjs";
let current=fixed;
const headroom={enter(){},leave(){},read(){return current}};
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
    { DB,headroom },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = (w) => call(w, "sync/events");
const prompt={body:"A question",lang:"ja",context:[],tag:"",n:3,kind:"adaptive",priority:1,bounty:0,days:1};
current=policy(.95);
assert.deepEqual((await sync(a)).boostPrices,[0,5,10]);
q("update market set fee=0,sampled=unixepoch()").run();
assert.equal((await call(a,"prompt",{...prompt,goal:"speed",boostFee:2})).error,"PRICE_CHANGED");
assert.equal((await sync(a)).balance,10*M);
current=policy(.1);
const cheap={...prompt,goal:"speed",boostFee:2};
const k1=id(),cheapPost=await call(d,"prompt",cheap,k1);
assert.equal(cheapPost.status,200);
assert.equal((await sync(d)).balance,9*M);
current=policy(.96);
assert.deepEqual(await call(d,"prompt",cheap,k1),cheapPost);
assert.equal((await sync(d)).balance,9*M);
assert.equal((await call(d,"prompt",{...prompt,goal:"speed",boostFee:5})).status,200);
assert.equal((await sync(d)).balance,4*M);
q("update prompts set closed=1 where u=?").run(d.u);
console.log("PASS re-quote, cheaper debit, peak fee, replay");
current=fixed;
await sync(a);
q("update market set fee=0,sampled=unixepoch()").run();
for(const [goal,priority] of [["speed",1],["more",2]]){
 const key=id(),payload={...prompt,goal,priority,fee:0};
 const sent=await call(a,"prompt",payload,key);
 assert.equal(sent.status,200,JSON.stringify(sent));
 assert.deepEqual(await call(a,"prompt",payload,key),sent);
 assert.equal(q("select goal from boost_goal where p=?").get(sent.id).goal,goal);
}
assert.equal((await sync(a)).balance,3*M);
assert.notEqual((await call(a,"prompt",{...prompt,goal:"more",priority:0})).status,200);
assert.equal((await sync(a)).balance,3*M);
console.log("PASS goals, cost, retry, free boost rejection");
// Leave one eligible unanswered question with its initial invitations
// already issued. Another question has a first response.
const getP=g=>q("select p from boost_goal join prompts on prompts.id=p where goal=? and closed=0").get(g).p;
const pending=getP("speed"),answered=getP("more");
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
