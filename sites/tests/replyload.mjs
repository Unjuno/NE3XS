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
  const start = performance.now();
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
const askers = Array.from({ length: 500 }, (_, i) => account("ask", i)),
  team = Array.from({ length: 100 }, (_, i) => account("answer", i));

for (let i = 0; i < 500; i++) {
  const p = id();
  q(
    "insert into prompts values(?,?,?,'[]',?,'books','adaptive',3,0,unixepoch(),unixepoch()+600,0)",
  ).run(p, askers[i].u, "Question " + i, askers[i].lang);
  q("insert into assignments values(?,?,?,unixepoch(),0)").run(
    p,
    team[i % 100].u,
    "#1234",
  );
}
q("insert or ignore into secrets values('alias',?)").run(id());
const work = team.map((w) =>
  q(
    "select p.id,p.body from assignments a join prompts p on a.p=p.id where a.u=?",
  ).all(w.u),
);
const started = performance.now();
const cpu = process.cpuUsage();
await Promise.all(
  team.map(async (u, i) => {
    for (const p of work[i]) {
      const r = await call(u, "reply", {
        p: p.id,
        body: "Reply to " + p.body,
        ask: 0,
      });
      assert.equal(r.status, 200);
    }
  }),
);
const ms = Math.round(performance.now() - started);
const used = process.cpuUsage(cpu);
let vals = timings.reply.sort((a, b) => a - b);
console.log(
  "500 preassigned replies, 100 senders. Wall, CPU, p50, p95 in ms",
  ms,
  Math.round((used.user + used.system) / 1000),
  Math.round(vals[249]),
  Math.round(vals[474]),
);
assert.equal(q("select count(*) n from responses").get().n, 500);
