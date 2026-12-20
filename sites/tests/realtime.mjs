import { createHash, randomUUID as uuid } from "node:crypto";
import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";

// Count database boundary calls, not SQL statements or simulated milliseconds.
const db = database(),
  q = (s) => db.raw.prepare(s);
let trips = 0,
  statements = 0,
  fullReads = 0;
const DB = {
  prepare(s) {
    if (s.includes("from user_events where u=? and id>?")) fullReads++;
    const inner = db.prepare(s);
    const wrapper = {
      inner,
      bind(...a) {
        inner.bind(...a);
        return this;
      },
    };
    for (const kind of ["run", "all", "first"])
      wrapper[kind] = (...args) => {
        trips++;
        statements++;
        return inner[kind](...args);
      };
    return wrapper;
  },
  batch(items) {
    trips++;
    statements += items.length;
    return db.batch(items.map((item) => item.inner));
  },
};
const now = Math.floor(Date.now() / 1000),
  origin = "https://example.org";
q("insert into config values('gc',?)").run(now + 600);
q("insert into secrets values('alias',?)").run(uuid());
q("insert into market values(1,?,0,1)").run(now);
function user(mode) {
  const id = uuid(),
    token = uuid(),
    stream = {};
  const session = createHash("sha256").update(token).digest("hex");
  q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
    id,
    now - 90000,
    mode,
    now,
  );
  q("insert into sessions values(?,?,?)").run(session, id, now + 600);
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
  ).run(uuid(), id, now);
  let cursor = 0;
  async function call(path, body, status = 200, key = uuid()) {
    const response = await api(
      new Request(origin + "/api/" + path, {
        method: body ? "POST" : "GET",
        body: JSON.stringify(body),
        headers: {
          cookie: "__Host-ne3xs=" + token,
          Origin: origin,
          "X-NE3XS-Client": "1",
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
      }),
      { DB, stream: body ? undefined : stream },
    );
    const result = await response.json();
    assert.equal(response.status, status, path + " " + result.error);
    if (result.events?.length) cursor = result.events.at(-1).id;
    assert.ok(!JSON.stringify(result).includes("stream_rev"));
    return result;
  }
  const read = (status = 200) =>
    call("sync/events?cursor=" + cursor, undefined, status);
  return { id, session, stream, call, read };
}
const A = user("ask"),
  B = user("answer"),
  C = user("ask");
for (const u of [A, B, C]) await u.read();
trips = statements = fullReads = 0;
for (let i = 0; i < 25; i++) {
  const v = await A.read();
  if (process.env.BASELINE) continue;
  assert.equal(v.unchanged, true);
}
console.log({ ticks: 25, trips, statements, fullReads });
if (process.env.BASELINE) process.exit(0);
assert.deepEqual([trips, statements, fullReads], [25, 50, 0]);
const input = {
  body: "Weekend reading",
  lang: "ja",
  tag: "",
  context: [],
  kind: "adaptive",
  n: 3,
  bounty: 2,
  priority: 0,
  days: 1,
};
const { id: p } = await A.call("prompt", input);
assert.equal((await B.read()).prompts[0].id, p);
assert.equal((await A.read()).reserved, 2e6);
assert.equal((await C.read()).unchanged, true);
trips = 0;
const key = uuid(),
  body = { p, body: "A recommendation to start with", ask: 0 };
const receipt = await B.call("reply", body, 200, key);
console.log("reply trips", trips);
assert.equal(trips, 2);
assert.deepEqual(await B.call("reply", body, 200, key), receipt);
const answer = await A.read();
assert.equal(answer.replies.length, 1);
assert.equal(answer.replies[0].id, receipt.id);
assert.equal((await B.read()).replies[0].id, receipt.id);
for (const x of [A, B]) assert.equal((await x.read()).unchanged, true);
const r = receipt.id;
await A.call("rate", { r, q: 3 });
assert.equal((await B.read()).replies[0].rating, 3);
assert.equal((await A.read()).replies[0].rating, 3);
await A.call("release", { r, amount: 2 });
assert.equal((await A.read()).reserved, 0);
assert.equal((await B.read()).balance, 12e6);
const invite = await A.call("rtc/invite", { r, mime: "image/png", bytes: 256 });
assert.equal((await B.read()).incoming, true);
await B.call("rtc/end", { id: invite.id });
assert.equal((await B.read()).incoming, false);
await A.call("block", { p, r });
assert.equal((await B.read()).prompts.length, 0);
assert.equal((await A.read()).replies.length, 0);
assert.equal((await B.call("reply", body, 404)).error, "NOT_FOUND");
q("update users set mode='idle' where id=?").run(B.id);
assert.equal((await B.read()).mode, "idle");
C.stream.until = now - 1;
assert.ok((await C.read()).prompts);
assert.equal((await C.read()).unchanged, true);
q("delete from sessions where id=?").run(C.session);
await C.read(401);
q("update limits set n=90 where k like ?").run(A.id + ":r%");
await A.read(429);
assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n, 0);
assert.equal(q("pragma integrity_check").get().integrity_check, "ok");
console.log(
  "PASS idle reads, immediate assignment, replies, replay, ratings, release, media, blocks, TTL, mode, revocation, quota",
);
