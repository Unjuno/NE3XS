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
const t = performance.now();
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
assert.ok(sent.every((r) => r.status === 200));
const covered = () =>
  q("select count(distinct p) n from assignments where skip=0").get().n;
const before = covered();
assert.ok(
  before >= 495,
  "At least 99% direct delivery in the balanced 500-question burst",
);
for (const user of team) {
  if (covered() === 500) break;
  q("update users set seen=0 where id=?").run(user.u);
  await call(user, "sync/events");
}
const after = covered();
console.log({ before, after, ms: Math.round(performance.now() - t) });
assert.equal(
  q(
    "select count(*) n from assignments a join prompts p on p.id=a.p join users u on u.id=a.u where u.lang<>p.lang or p.u=a.u",
  ).get().n,
  0,
);
assert.equal(
  q(
    "select max(n) n from (select count(*) n from assignments group by u)",
  ).get().n,
  5,
);
assert.equal(after, 500);
await Promise.all(
  team.map(async (u) => {
    const inbox = await call(u, "sync/events");
    for (const p of inbox.prompts) {
      const r = await call(u, "reply", {
        p: p.id,
        body: "Reply to " + p.body,
        ask: 0,
      });
      assert.equal(r.status, 200);
    }
  }),
);
await Promise.all(
  askers.map(async (u, i) => {
    const view = await call(u, "sync/events");
    assert.equal(view.replies.length, 1);
    assert.equal(view.replies[0].body, "Reply to Question " + i);
  }),
);
// 100 concurrent pairs, 5 waves. Signalling only, never load a shared relay.
const ids = new Map(askers.map((a) => [a.u, a]));
const groups = team.map((user) =>
  q(
    "select r.id,r.p,p.u from responses r join prompts p on p.id=r.p where r.u=?",
  ).all(user.u),
);
for (let round = 0; round < 5; round++)
  await Promise.all(
    team.map(async (b, i) => {
      const item = groups[i][round],
        a = ids.get(item.u),
        point = "04" + "34".repeat(64);
      const inv = await call(a, "rtc/invite", {
        r: item.id,
        point,
        mime: i % 2 ? "image/png" : "audio/wav",
        bytes: 10485760,
      });
      assert.equal(inv.status, 200);
      const ref = { id: inv.id },
        list = "rtc/list?p=" + item.p;
      assert.equal((await call(b, list)).links[0].phase, "https_invite");
      assert.equal((await call(b, "rtc/join", { ...ref, point })).status, 200);
      assert.equal((await call(a, list)).links[0].phase, "https_stream");
      assert.equal((await call(b, "rtc/ack", ref)).status, 200);
      assert.equal((await call(a, list)).links[0].phase, "verified");
      assert.equal((await call(a, "rtc/end", ref)).status, 200);
    }),
  );
assert.equal(q("select count(*) n from peer_links").get().n, 0);
console.log(
  "PASS 500 signalling sessions, 100 concurrent pairs, 0 remaining links",
);
for (const [path, vals] of Object.entries(timings)) {
  vals.sort((a, b) => a - b);
  console.log(
    path,
    vals.length,
    "p50/p95 ms",
    ...[0.5, 0.95].map((p) => Math.round(vals[Math.ceil(vals.length * p) - 1])),
  );
}
console.log(
  "PASS 500/500 indexed replies, no cross-account or language mismatches",
);
q("update prompts set closed=1").run();
q("update users set mode='idle'").run();
for (let i = 0; i < 499; i++)
  q(
    "insert into prompts values(?,?,'filled','[]','ja','','adaptive',10,0,unixepoch(),unixepoch()+600,0)",
  ).run(id(), askers[0].u);
const race = await Promise.all(
  askers.slice(0, 12).map((u) =>
    call(u, "prompt", {
      body: "ceiling",
      lang: u.lang,
      context: [],
      tag: "",
      n: 3,
      kind: "adaptive",
      priority: 0,
      bounty: 0,
      days: 1,
    }),
  ),
);
assert.equal(race.filter((r) => r.status === 200).length, 1);
assert.equal(
  race.filter((r) => r.status === 429 && r.error === "QUEUE_SATURATED").length,
  11,
);
assert.equal(q("select count(*) n from prompts where closed=0").get().n, 500);
console.log(
  "PASS 499 + 12 simultaneous submissions: 1 admitted, 11 backpressured",
);
