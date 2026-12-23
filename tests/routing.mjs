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
import { forecast, width, bonus } from "../nexus/api.mjs";
assert.deepEqual([14, 15, 30, 60].map(bonus), [1, 1.2, 1.5, 2]);
assert.deepEqual(
  [
    width(4, 0.4, false),
    width(9, 0.4, false),
    width(16, 0.4, false),
    width(16, 0.4, true),
  ],
  [1, 2, 3, 1],
);
const rows = [
  ["数学、写真", "ja", 1, 0, 5, 1, 8, 80],
  ["数学", "ja", 1, 0, 4, 1, 11, 80],
  ["旅行", "ja", 1, 1, 0, null, null, 70],
];
const expert = forecast(rows, "数学", 1);
assert.equal(expert.specialty, "数学");
assert(expert.prob > forecast(rows, "旅行", 1).prob);
const p = seed(0);
q("insert into assignments values(?,?,'Human #1234',unixepoch(),0)").run(
  p,
  b.u,
);
const pulse = "sync/events?cursor=0&work=1&typing=" + p,
  view = "sync/events?cursor=0&wait=" + p;
await call(d, pulse);
assert.equal(q("select count(*) n from composing").get().n, 0);
await call(b, pulse);
assert.equal(
  (await call(a, view)).prompts.find((x) => x.id === p).writing,
  true,
);
q("update users set mode='answer',seen=0 where id=?").run(c.u);
await sync(c);
const count = () => q("select count(*) n from assignments where p=?").get(p).n;
assert.equal(count(), 1);
q("update composing set started=unixepoch()-8").run();
q("update users set seen=0 where id=?").run(c.u);
await sync(c);
assert.equal(count(), 2);
q("update composing set until_ts=unixepoch()-1").run();
assert(!(await call(a, view)).prompts.find((x) => x.id === p).writing);
console.log(
  "PASS probability, specialist, widths, timed mining, typing authorization, suppression, expiry, hard stop",
);
q("update prompts set closed=1").run();
for (let i = 0; i < 60; i++)
  q(
    "insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,'answer',unixepoch())",
  ).run(id());
const root = (
  await call(a, "prompt", {
    body: "Travel",
    fee: 3,
    lang: "ja",
    tag: "travel",
    kind: "adaptive",
    context: [],
    bounty: 0,
    priority: 0,
    n: 3,
    days: 1,
  })
).id;
const occupancy = () =>
  q("select count(*) n from assignments where p=?").get(root).n;
assert.equal(occupancy(), 3);
q("update prompts set created=unixepoch()-65 where id=?").run(root);
q("update users set seen=0 where id=?").run(d.u);
await sync(d);
assert.equal(occupancy(), 12);
console.log("PASS real SQL adaptive first three, spare capacity at 60s");
