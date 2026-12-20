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
function seed(age) {
  const x = id();
  q(
    "insert into prompts values(?,?,?,'[]','ja','','adaptive',10,0,?,unixepoch()+3600,0)",
  ).run(x, a.u, "Sample", now - age);
  return x;
}
const { affinity } = await import("../nexus/api.mjs");
q("update users set mode='ask',seen=0").run();
const root = seed(0),
  other = seed(1),
  more = seed(2),
  wrong = seed(3),
  closed = seed(4);
q("update prompts set u=? where id!=?").run(b.u, root);
q("update prompts set lang='en' where id=?").run(wrong);
q("update prompts set closed=1 where id=?").run(closed);
async function waiting(w, p = root) {
  q("update users set seen=0 where id=?").run(w.u);
  const v = await call(w, "sync/events?cursor=0&wait=" + p);
  assert.equal(v.status, 200);
  assert.equal(v.mode, "ask");
  return v.prompts.filter((x) => !x.mine);
}
assert.equal((await waiting(c)).length, 0);
q("insert into blocks values(?,?)").run(b.u, a.u);
assert.equal((await waiting(a)).length, 0);
q("delete from blocks").run();
assert.equal((await sync(a)).prompts.length, 1);
await Promise.all([waiting(a), waiting(a)]);
const [item] = await waiting(a),
  [copy] = await waiting(a);
assert([other, more].includes(item.id));
assert.equal(item.id, copy.id);
assert.equal((await call(a, "skip", { p: item.id })).status, 200);
const [next] = await waiting(a);
assert([other, more].includes(next.id) && next.id !== item.id);
assert.equal((await waiting(b, next.id))[0].id, root);
const answer = (w, p) =>
  call(w, "reply", { p, body: "This is a complete and useful answer", ask: 0 });
assert.equal((await answer(b, root)).status, 200);
assert.equal((await answer(a, next.id)).status, 200);
assert.equal((await sync(a)).replies.length, 2);
assert.equal((await sync(b)).replies.length, 2);
assert.equal((await waiting(a)).length, 1);
assert.equal((await answer(c, next.id)).status, 404);
assert(
  affinity([["travel", "ja", 1, 0, 5, 1]], "travel", "ja", 1) >
    affinity([["travel", "ja", 1, 1, 0, null]], "travel", "ja", 1),
);
assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n, 0);
console.log(
  "PASS reciprocal waiting, no self/foreign/language/block leaks, one offer, skip, drafts, affinity, conservation",
);
q("update market set sampled=unixepoch(),fee=2").run();
const newcomer = {
  body: "Trial",
  context: [],
  lang: "ja",
  tag: "",
  kind: "adaptive",
  n: 3,
  priority: 0,
  bounty: 0,
  days: 1,
};
assert.equal((await sync(d)).fee, 0);
assert.equal(
  (await call(d, "prompt", { ...newcomer, priority: 1 })).status,
  200,
);
assert.equal((await call(d, "prompt", newcomer)).status, 200);
assert.equal((await sync(d)).fee, 2);
assert.equal((await sync(d)).balance, 8 * M);
console.log(
  "PASS two starter base waivers with grant, optional priority billed",
);
