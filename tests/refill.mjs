// Exercise the portable Worker, including HTTP metering, with local data only.
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
import { readFileSync } from "node:fs";
import { database } from "./db.mjs";
import { checkpoint, migrateSQLite } from "./qa/schema.mjs";
import worker from "../dist/server/index.js";
const DB = migrateSQLite(database(null, checkpoint)),
  q = (s) => DB.raw.prepare(s),
  origin = "https://example.org";
const now = Math.floor(Date.now() / 1000);
q("insert into secrets values('alias',?)").run(id());
q("insert into market values(1,?,0,1)").run(now);
const original = DB.batch.bind(DB);
let batches = 0;
DB.batch = (items) => {
  batches++;
  return original(items);
};
async function call(path, input, status, token = "", originHeader = origin) {
  const before = q("select coalesce(sum(hits),0) n from request_meter").get().n;
  batches = 0;
  const r = await worker.fetch(
    new Request(origin + "/api/" + path, {
      method: input ? "POST" : "GET",
      headers: {
        "X-NE3XS-Client": "1",
        "Idempotency-Key": id(),
        Origin: originHeader,
        "Content-Type": "application/json",
        cookie: token ? "__Host-ne3xs=" + token : "",
      },
      body: input ? JSON.stringify(input) : undefined,
    }),
    { DB },
  );
  const result = await r.json();
  assert.equal(r.status, status, path + " " + result.error);
  assert.equal(q("select sum(hits) n from request_meter").get().n, before + 1);
  return result;
}
const signup = { kind: "signup", age: true };
await call("options", { ...signup, age: false }, 403);
await call("options", signup, 403, "", "https://wrong.test");
await call("options", {}, 400);
await call("sync/events", null, 401);
assert.equal(q("select count(*) n from challenges").get().n, 0);
const { challenge } = await call("options", signup, 200);
assert.equal(batches, 2);
const isActive = () =>
  q("select count(*) n from challenges where id=? and age_confirmed=1").get(
    challenge,
  ).n;
assert.equal(isActive(), 1);
const subnet = q("select k from limits limit 1").get().k.split(":w")[0];
for (let i = 0; i <= 1; i++)
  q("insert or replace into limits values(?,40,?)").run(
    subnet + ":w" + (Math.floor(now / 60) + i),
    now + 120,
  );
await call("options", signup, 429);
await call("finish", { challenge, credential: {} }, 429);
assert.equal(isActive(), 1);
assert.equal(q("select count(*) n from challenges").get().n, 1);
q("delete from limits").run();
await call("finish", { challenge, credential: {} }, 403);
assert.equal(isActive(), 0);
await call("finish", { challenge, credential: {} }, 403);
q("update request_meter set hits=500000").run();
await call("options", signup, 429);
assert.equal(q("select count(*) n from challenges").get().n, 0);
q("update request_meter set hits=0").run();
console.log(
  "PASS 1 meter hit per HTTP request, signup 2 batches, age, Origin, pressure, challenge quota, invalid assertion and replay",
);
function user(mode) {
  const u = id(),
    token = id();
  q(
    "insert into users(id,created,age,mode,seen,lang,cap) values(?,?,1,?,?,'ja',1)",
  ).run(u, now, mode, now);
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  return { u, token };
}
const a = user("ask"),
  b = user("answer"),
  c = user("idle");
function ask(lang = "ja", kind = "adaptive", expires = now + 580) {
  const p = id();
  q("insert into prompts values(?,?,'test','[]',?,'',?,3,0,?,?,0)").run(
    p,
    a.u,
    lang,
    kind,
    now,
    expires,
  );
  return p;
}
const offer = (p, x) =>
  q("insert into assignments values(?,?,?,?,0)").run(p, x.u, id(), now);
const skip = (p, x) =>
  q("update assignments set skip=1 where p=? and u=?").run(p, x.u);
const first = ask();
offer(first, b);
const en = ask("en"),
  next = ask(),
  gone = ask(),
  old = ask("ja", "adaptive", now - 1),
  multi = ask("ja", "multicast");
q("update prompts set closed=1 where id=?").run(gone);
const pending = () =>
  q("select pending from waiting_first order by pending")
    .all()
    .map((r) => r.pending);
assert.deepEqual(pending(), [en, next].sort());
// Simulate installing the index on a populated v17 database.
DB.raw.exec(
  "drop trigger first_created; drop trigger first_offered; drop trigger first_skipped; drop trigger first_changed; drop table waiting_first;",
);
DB.raw.exec(readFileSync("drizzle/0018_first_delivery.sql", "utf8"));
assert.deepEqual(pending(), [en, next].sort());
DB.raw.exec("begin");
offer(next, c);
assert.deepEqual(pending(), [en]);
DB.raw.exec("rollback");
assert.deepEqual(pending(), [en, next].sort());
await call("reply", { p: first, body: "My answer", ask: 0 }, 200, b.token);
assert.equal(
  q("select count(*) n from assignments where p=? and u=?").get(next, b.u).n,
  1,
);
assert.deepEqual(pending(), [en]);
skip(first, b);
assert.deepEqual(pending(), [en]);
offer(next, c);
skip(next, b);
assert.deepEqual(pending(), [en]);
skip(next, c);
assert.deepEqual(pending(), [en, next].sort());
q("update prompts set expires=unixepoch()-1 where id=?").run(next);
assert.deepEqual(pending(), [en]);
q("update prompts set closed=1 where id=?").run(en);
assert.deepEqual(pending(), []);
// An arrival between the preflight and the reply commit must not wait for polling.
const active = ask();
offer(active, b);
const batch = DB.batch.bind(DB);
let arrival;
DB.batch = (statements) => {
  const rows = batch(statements);
  if (
    !arrival &&
    rows.some((row) =>
      row.results?.some((r) => {
        const actor = r.actor_data && JSON.parse(r.actor_data);
        return actor?.id === b.u && actor.replyOwner && !pending().length;
      }),
    )
  )
    arrival = ask();
  return rows;
};
await call("reply", { p: active, body: "Race", ask: 0 }, 200, b.token);
DB.batch = batch;
assert.ok(arrival);
assert.equal(
  q("select count(*) n from assignments where p=? and u=?").get(arrival, b.u).n,
  1,
);
assert.deepEqual(q("pragma foreign_key_check").all(), []);
assert.equal(q("pragma integrity_check").get().integrity_check, "ok");
console.log(
  "PASS populated migration, rollback, immediate reply refill, language, skip, multi-recipient, close, expiry and integrity",
);
