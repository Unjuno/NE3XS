import { api, reward, tokens } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
const DB = database(),
  q = (s) => DB.raw.prepare(s),
  M = 1e6,
  now = Math.floor(Date.now() / 1000);
const persons = [];
for (let i = 0; i < 11; i++) {
  const u = id(),
    token = id();
  persons.push({ u, token });
  q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
    u,
    now - 900000,
    "ask",
    0,
  );
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?-900000,null)",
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
const outsider=persons[10];
const group=()=>q("select sum(available_micro_emp) n from wallets where user_id<>?").get(outsider.u).n/M;
const start=group();
const roots=[];
for(let i=0;i<8;i++){
 const p=id();
 q("insert into prompts values(?,?,?,'[]','ja','','adaptive',10,0,?,?,0)").run(p,persons[i].u,"Fixture",now-90,now+600);
 q("insert into assignments values(?,?,?,unixepoch(),0)").run(p,persons[8].u,"B001");
 roots.push(p);
}
const send=(p,k=id())=>call(persons[8],"reply",{p,body:"Synthetic substantial answer",ask:0},k);
assert.equal((await send(roots[0])).status,200);
assert.equal(group(),start);
q("insert into movements values(?,?,'sink',4000000,'utility',null,null,unixepoch(),null)").run(id(),outsider.u);
for(const p of roots.slice(1)){
 const key=id(),res=await send(p,key);
 assert.equal(res.status,200,JSON.stringify(res));
 assert.deepEqual(await send(p,key),res);
}
assert.equal(group(),start+3);
assert.equal(q("select count(*) n from movements where kind='shortage'").get().n,3);
console.log({start,end:group(),externalBurn:4,unrelatedIssuance:3});
