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
const old = seed(240),
  fresh = seed(10),
  rescue = seed(465),
  ancient = seed(1900);
q("update users set cap=1,mode='answer' where id in (?,?)").run(b.u, c.u);
const next = async (who) => {
  q("update users set seen=0 where id=?").run(who.u);
  return (await sync(who)).prompts.filter((p) => !p.covered && !p.closed);
};
assert.equal((await next(b))[0].id, ancient);
assert.equal((await call(a, "close", { p: ancient })).status, 200);
assert.equal((await next(b))[0].id, rescue);
assert.equal((await next(c))[0].id, fresh);
for (const p of [fresh, old])
  assert.equal((await call(a, "close", { p })).status, 200);
assert.equal((await next(c))[0].id, rescue);
const body = "Here is a thoughtful answer to the question.";
const reply = { body, p: rescue, ask: 0 };
assert.equal((await call(b, "reply", reply)).status, 200);
const pending = seed(0);
assert.equal((await next(c))[0].id, pending);
assert((await sync(c)).prompts.find((p) => p.id === rescue).covered);
assert.equal((await call(c, "reply", reply)).status, 200);
const first = q("select id from responses where p=? and u=?").get(rescue, b.u);
const second = q("select id from responses where p=? and u=?").get(rescue, c.u);
const d0 = q("select factor from market").get().factor;
for (const [ref, multiplier] of [
  [second, 1],
  [first, 1.2],
]) {
  assert.equal((await call(a, "rate", { r: ref.id, q: 5 })).status, 200);
  assert.equal(
    q("select amount from movements where r=? and kind='mine'").get(ref.id)
      .amount,
    reward(tokens(body), 5, d0 * multiplier),
  );
}
assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n, 0);
console.log(
  "PASS aging, rescue, capacity release, draft submission, first award only, zero sum",
);
