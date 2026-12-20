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
// Each of 500 distinct users asks once and answers once. Rotate active windows.
// No simulated human dwell time. Only app execution and SQLite are timed.
const people = Array.from({ length: 500 }, (_, i) => account("ask", i));
const wave = 10;
q("update users set cap=1").run();
for (let start = 0; start < 500; start += wave) {
  const askers = people.slice(start, start + wave);
  const responders = askers.map((_, i) => people[(start + 250 + i) % 500]);
  for (const u of responders)
    q("update users set mode='answer',seen=unixepoch() where id=?").run(u.u);
  const sent = await Promise.all(
    askers.map((u, i) =>
      call(u, "prompt", {
        body: "Window " + (start + i),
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
  for (const result of sent) assert.equal(result.status, 200);
  for (const u of responders) {
    if (
      q("select count(*) n from assignments where skip=0").get().n ===
      start + wave
    )
      break;
    q("update users set seen=0 where id=?").run(u.u);
    await call(u, "sync/events");
  }
  await Promise.all(
    responders.map(async (u) => {
      const view = await call(u, "sync/events");
      const rows = view.prompts.filter((p) => !p.mine && !p.covered);
      assert.equal(rows.length, 1);
      const p = rows[0];
      assert.equal(p.lang, u.lang);
      const res = await call(u, "reply", {
        p: p.id,
        body: "Reply " + p.body,
        ask: 0,
      });
      assert.equal(res.status, 200);
    }),
  );
  await Promise.all(
    askers.map(async (u, i) => {
      const view = await call(u, "sync/events");
      const rows = view.replies.filter((r) => r.p === sent[i].id);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].body, "Reply Window " + (start + i));
    }),
  );
  for (const u of responders)
    q("update users set mode='ask',seen=0 where id=?").run(u.u);
}
assert.equal(q("select count(distinct u) n from responses").get().n, 500);
assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n, 0);
console.log("PASS 500 rotating users, 50 batches of ten, zero sum");
for (const [path, values] of Object.entries(timings)) {
  values.sort((a, b) => a - b);
  console.log(
    path,
    values.length,
    ...[0.5, 0.95].map((f) =>
      values[Math.ceil(f * values.length) - 1].toFixed(1),
    ),
  );
}
