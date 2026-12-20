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
        "X-NE3XS-Offer": "1",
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

// One quarter of users stay on a waiting screen. Each has three potential
// questions in their language. Distinct root language isolates that backlog.
const users = Number(process.argv[2]) || 100;
assert([100, 300, 500].includes(users));
const viewers = [],
  short = new Set(),
  owners = new Map();
q("insert or ignore into secrets values('alias',?)").run(id());
q("insert into market values(1,?,0,1)").run(now);
for (let i = 0; i < users; i++) {
  const a = account("ask", i),
    root = i < users / 4,
    p = id(),
    brief = i % 4 < 2;
  if (root) viewers.push({ ...a, p, done: 0 });
  if (brief) short.add(p);
  owners.set(p, a);
  q("insert into prompts values(?,?,?,'[]',?,?,'adaptive',10,0,?,?,0)").run(
    p,
    a.u,
    brief ? "One line?" : "Detail ".repeat(32),
    root ? "fr" : a.lang,
    brief ? "books" : "tech",
    now,
    now + 3600,
  );
}
q("update users set seen=unixepoch()").run();
const start = performance.now(),
  rounds = [];
for (let turn = 0; turn < 3; turn++) {
  const wave = await Promise.all(
    viewers.map(async (v) => {
      const s = await call(v, "sync/events?cursor=0&wait=" + v.p);
      assert.equal(s.status, 200);
      const a = s.prompts.filter((p) => !p.mine && !p.covered && !p.closed);
      assert(a.length <= 1);
      if (!a.length) return null;
      const p = a[0];
      assert.notEqual(owners.get(p.id).u, v.u);
      assert.equal(p.lang, v.lang);
      return { v, p };
    }),
  );
  const items = wave.filter(Boolean);
  rounds.push({
    offered: items.length,
    brief: items.filter(({ p }) => short.has(p.id)).length,
    unique: new Set(items.map(({ p }) => p.id)).size,
  });
  await Promise.all(
    items.map(async ({ v, p }) => {
      const r = await call(v, "reply", { p: p.id, body: "One line", ask: 0 });
      assert.equal(r.status, 200);
      v.done++;
    }),
  );
}
const elapsed = Math.round(performance.now() - start);
assert.equal(
  q(
    "select count(*) n from (select p from assignments join prompts on prompts.id=p group by p having count(*)>case when max(at)-created<15 then 3 when max(at)-created<45 then 6 else 10 end)",
  ).get().n,
  0,
);
console.log(
  JSON.stringify({
    users,
    viewers: viewers.length,
    rounds,
    completed: viewers.filter((v) => v.done === 3).length,
    elapsed,
  }),
);
DB.raw.close();
