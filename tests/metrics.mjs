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
for (const who of persons) {
  await sync(who);
  assert.equal((await call(who, "owner_daily")).status, 404);
}
q("update daily_scratch set t=? where u=?").run(now - 8, b.u);
q("update users set seen=0 where id=?").run(b.u);
await call(b, "sync/events?cursor=0&work=1");
const reader = () => q("select * from owner_daily").get();
for (const delay of [10, 40, 90, 120]) {
  const p = seed(0);
  if (delay === 120) break;
  q("insert into assignments values(?,?,?,?,0)").run(
    p,
    b.u,
    "Human #1234",
    now,
  );
  for (let n = 0; n < 2; n++)
    q("insert into responses values(?,?,?,?,?,null,0)").run(
      id(),
      p,
      b.u,
      "test",
      now + delay + n,
    );
}
const row = reader();
assert.deepEqual(
  [
    row.dau,
    row.responders,
    row.participation_pct,
    row.two_plus,
    row.three_plus,
    row.replies,
    row.questions,
    row.unanswered,
    row.within_30s,
    row.within_60s,
    row.avg_first_s,
  ],
  [4, 1, 25, 1, 1, 6, 4, 1, 1, 2, 46.7],
);
assert.ok(row.seconds >= 8 && row.seconds <= 22);
console.log(row);
q(
  "insert into owner_daily(day_jst,dau,responders,questions,answered,seconds) values(?,5,2,3,1,120)",
).run("2020-01-03");
for (let i = 0; i < 2; i++) {
  DB.raw.exec("delete from config where k='gc';update users set seen=0");
  await sync(a);
}
assert.equal(
  q("select count(*) n from owner_daily where day_jst like '2020%'").get().n,
  0,
);
assert.equal(
  q("select avg_minutes from owner_monthly where month_jst='2020-01'").get()
    .avg_minutes,
  1,
);
assert.equal(
  q("select active_days from owner_monthly where month_jst='2020-01'").get()
    .active_days,
  5,
);
