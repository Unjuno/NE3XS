// Synthetic users on the local SQLite adapter only. No production writes.
const api = process.env.BASELINE
  ? (await import(process.env.BASELINE)).default.fetch
  : process.env.BUNDLE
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

// 24 simultaneous questions. Balanced languages, 50% answering.
const users = Number(process.argv[2] || 1000),
  size = 24;
assert([1000,10000].includes(users));
const askers = Array.from({ length: size }, (_, i) => account("ask", i)),
  team = Array.from({ length: users / 2 }, (_, i) => account("answer", i));
for(let i=size;i<users/2;i++) account("ask",i);
q("insert or ignore into secrets values('alias',?)").run(id());
if (!process.env.COLD) q("insert into market values(1,?,0,1)").run(now);
// Count DB trips independently of elapsed time, including prepared reads.
let trips = 0, statements = 0;
const batch = DB.batch.bind(DB),
  prepare = DB.prepare.bind(DB);
DB.batch = (statements) => {
  const count = trips;
  const res = batch(statements);
  trips = count + 1;
  return res;
};
DB.prepare = (query) => {
  const statement = prepare(query);
  for (const method of ["first", "run", "all"]) {
    const original = statement[method].bind(statement);
    statement[method] = (...args) => {
      trips++; statements++;
      return original(...args);
    };
  }
  return statement;
};
const cpu=process.cpuUsage();
const started = performance.now();
const sent = await Promise.all(
  askers.map((u, i) =>
    call(u, "prompt", {
      body: "Question " + i,
      lang: u.lang,
      context: [],
      tag: "books",
      n: 3,
      kind: "adaptive",
      priority: 0,
      bounty: 0,
      days: 1,
    }),
  ),
);
assert(sent.every((x) => x.status === 200));
const routed = performance.now();
const promptTrips = trips;
const rows = q(
  "select a.u,p.id,p.body,p.lang,p.u owner from assignments a join prompts p on p.id=a.p where a.skip=0 order by a.rowid",
).all();
const byId = new Map(team.map((x) => [x.u, x]));
const first = new Map();
for (const r of rows) {
  assert.equal(byId.get(r.u).lang, r.lang);
  assert.notEqual(r.owner, r.u);
  if (!first.has(r.id)) first.set(r.id, r);
}
assert.equal(first.size, size);
assert(
  q(
    "select max(n) n from (select count(*) n from assignments group by u)",
  ).get().n <= 5,
);
const tasks = [...first.values()];
const prior = statements;
const startReply = performance.now();
await Promise.all(
  tasks.map(async (r) => {
    const x = await call(byId.get(r.u), "reply", {
      p: r.id,
      body: "Reply to " + r.body,
      ask: 0,
    });
    assert.equal(x.status, 200);
  }),
);
const replied = performance.now();
assert.equal(q("select count(distinct p) n from responses").get().n, size);
const used=process.cpuUsage(cpu);
const out = {replySQL:statements-prior,cpuMs:(used.user+used.system)/1000,
  users,
  promptTrips,
  covered: first.size,
  assigned: rows.length,
  route: routed - started,
  replies: replied - startReply,
};
for (const [k, v] of Object.entries(timings)) {
  v.sort((a, b) => a - b);
  out[k + "95"] = v[Math.ceil(v.length * 0.95) - 1];
}
console.log(JSON.stringify(out));
DB.raw.close();
