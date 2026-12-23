// Synthetic users on the local SQLite adapter only. No production writes.
const api = process.env.BUNDLE
  ? (await import("../dist/worker.mjs")).default.fetch
  : (await import("../nexus/api.mjs")).api;
const timings = {};
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
const DB = database(),
  q = (s) => DB.raw.prepare(s),
  M = 1e6,
  now = Math.floor(Date.now() / 1000);
async function call(
  who,
  path,
  body,
  key = id(),
  origin = "https://example.org",
) {
  const cpu = process.cpuUsage(),
    start = performance.now();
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
  (timings[path.split("?")[0]] ??= []).push(performance.now() - start);
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
function account(mode, i) {
  const u = id(),
    token = id(),
    lang = i % 2 ? "ja" : "en";
  q(
    "insert into users(id,created,age,mode,seen,lang,tags,cap) values(?,?,1,?,?,?,?,5)",
  ).run(u, now, mode, mode === "answer" ? now : 0, lang, "books");
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
  ).run(id(), u, now);
  return { u, token, lang };
}
// Simultaneous requests from 20 percent of the population. Roles may overlap.
const N = Number(process.argv[2]),
  share = Number(process.argv[3]),
  count = Math.round(0.2 * N);
const team = Array.from({ length: Math.round(share * N) }, (_, i) =>
  account("answer", i),
);
const askers = Array.from({ length: count }, (_, i) => account("ask", i));
if (Number(process.argv[4])) {
  const owner = account("ask", 0);
  const p = q(
      "insert into prompts values(?,?,?,'[]',?,'books','adaptive',3,0,?,?,1)",
    ),
    a = q("insert into assignments values(?,?,?,?,0)"),
    r = q("insert into responses values(?,?,?,?,?,4,null)");
  for (let i = 0; i < Number(process.argv[4]); i++)
    for (const x of team) {
      const key = id();
      p.run(key, owner.u, "test", x.lang, now - 100, now + 400);
      a.run(key, x.u, "Human #0001", now - 90);
      r.run(id(), key, x.u, "ok", now - 80);
    }
}
const cpu = process.cpuUsage(),
  start = performance.now();
const out = await Promise.all(
  askers.map((x, i) =>
    call(x, "prompt", {
      body: "Example " + i,
      lang: x.lang,
      tag: "books",
      context: [],
      n: 3,
      kind: "adaptive",
      bounty: 0,
      priority: 0,
      days: 1,
    }),
  ),
);
assert(out.every((x) => x.status === 200));
const elapsed = performance.now() - start,
  offers = q(
    "select count(*) n,count(distinct p) d from assignments where p in(select id from prompts where closed=0)",
  ).get();
assert.equal(offers.d, count);
assert.equal(
  q(
    "select count(*) n from assignments a join users u on u.id=a.u join prompts p on p.id=a.p where p.lang<>u.lang",
  ).get().n,
  0,
);
console.log(
  N,
  share,
  count,
  offers.n,
  Math.round(elapsed),
  Math.round((count * 1000) / elapsed),
  Math.round(
    (process.cpuUsage(cpu).user + process.cpuUsage(cpu).system) / 1000,
  ),
);
