// node tests/qa/quota-retention.mjs [../previous]
// Virtual wall clock, real socket-frame API and migrated local SQLite.
// The optional comparison checkout supplies the handler and signal registry.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const previous = process.argv[2];
const source = (file) => pathToFileURL(resolve(previous ?? ".", "nexus", file));
const { api } = await import(source("api.mjs"));
const { localHints } = await import(source("socket.mjs"));
const start = Date.UTC(2026, 11, 28, 0, 0, 0) / 1000;
const minute = start / 60;
const key = (a, i) => a.id + ":r" + (minute + i);

function setup(t) {
  const DB = migrateSQLite(database(null, checkpoint));
  const { raw } = DB;
  t.after(() => raw.close());
  let now = start;
  t.mock.method(Date, "now", () => now * 1000);
  t.mock.method(Math, "random", () => 0.5);
  // Release real SHA-256 session digests together in a microtask. Thread-pool
  // jitter can otherwise turn one frame into a singleton outside the 2 ms
  // batch, which intentionally uses the ordinary GC schedule.
  t.mock.method(crypto.subtle, "digest", async (algorithm, data) => {
    assert.equal(algorithm, "SHA-256");
    return Uint8Array.from(createHash("sha256").update(data).digest()).buffer;
  });
  raw.function("unixepoch", () => now);
  const sql = (text) => raw.prepare(text);
  sql("insert or replace into config values('gc',?)").run(start + 900);
  sql("insert or replace into secrets values('alias',?)").run(id());
  const feed = localHints(DB);
  function client(actor, expires = start + 3600) {
    const u = actor?.id ?? id(),
      token = id();
    if (!actor)
      sql(
        "insert into users(id,created,age,mode,seen) values(?,?,1,'answer',?)",
      ).run(u, start - 200000, start - 12);
    sql("insert into sessions values(?,?,?)").run(
      createHash("sha256").update(token).digest("hex"),
      u,
      expires,
    );
    return { id: u, token, stream: {} };
  }
  async function read(actor) {
    const { id, token, stream } = actor;
    const response = await api(
      {
        url: "https://example.test/api/sync/events?cursor=0",
        method: "GET",
        headers: new Headers({
          "X-NE3XS-Client": "1",
          cookie: "__Host-ne3xs=" + token,
        }),
      },
      { DB, feed, socketActor: id, stream, socketFrame: true },
    );
    const body = await response.json();
    if (response.status === 200 && !body.unchanged)
      assert.deepEqual(body.prompts, []);
    return response.status;
  }
  const send = (clients) => Promise.all(clients.map(read));
  const seed = (k, n, expiry) =>
    sql("insert into limits values(?,?,?)").run(k, n, expiry);
  const bucket = (k) => sql("select n,expires from limits where k=?").get(k);
  return {
    send,
    sql,
    seed,
    client,
    bucket,
    advance: (s) => {
      now = start + s;
    },
  };
}

test("active sockets retain three minute buckets across the ordinary 15-minute GC", async (t) => {
  const { send, sql, seed, client, bucket, advance } = setup(t);
  const group = Array.from({ length: 24 }, () => client());
  const dormant = client();
  seed(key(dormant, -3), 2, start - 1);
  const timeline = [];
  for (let seconds = 0; seconds <= 1230; seconds += 30) {
    advance(seconds);
    const statuses = await send(group);
    assert(
      statuses.every((s) => s === 200),
      JSON.stringify(statuses),
    );
    const m = Math.floor(seconds / 60);
    const n = seconds % 60 === 0 ? 1 : 2;
    for (const a of group) {
      assert.equal(bucket(key(a, m)).n, n);
      if (m >= 1) assert.equal(bucket(key(a, m - 1)).n, 2);
      if (m >= 2 && !previous) assert.equal(bucket(key(a, m - 2)).n, 2);
      if (!previous && m >= 3) assert.equal(bucket(key(a, m - 3)), undefined);
    }
    const { rows } = sql("select count(*) rows from limits where k<>?").get(
      key(dormant, -3),
    );
    if (!previous) assert.equal(rows, Math.min(3, m + 1) * group.length);
    if (n === 2) timeline.push(rows);
    assert.equal(
      !!bucket(key(dormant, -3)),
      seconds < 900,
      "dormant actor relies on ordinary GC",
    );
  }
  assert.equal(
    Number(sql("select v from config where k='gc'").get().v),
    start + 1800,
  );
  assert.equal(sql("select count(*) n from request_meter").get().n, 0);
  console.log(
    JSON.stringify({
      actors: group.length,
      ticks: 42,
      intervalSeconds: 30,
      rowsByMinute: timeline,
      peak: Math.max(...timeline),
    }),
  );
});

test("only each admitted actor's expired bucket is reclaimed", async (t) => {
  const { send, seed, client, bucket, sql } = setup(t);
  const a = client(),
    b = client(),
    expired = client(null, start),
    full = client(),
    live = client(),
    unrelated = client(),
    mismatch = client();
  const preserve = [
    [key(a, -4), 3, start - 120],
    [key(a, -2), 4, start + 1],
    [key(a, -1), 5, start + 60],
    [a.id + ":w" + (minute - 3), 6, start - 1],
    [a.id + ":free-question", 1, start + 86400],
    ["award:" + id(), 3, start + 86400],
    [key(expired, -3), 1, start - 60],
    [key(full, -3), 1, start - 60],
    [key(full, 0), 90, start + 120],
    [key(live, -3), 2, start + 1],
    [key(unrelated, -3), 1, start - 60],
    [key(mismatch, -3), 3, start - 60],
  ];
  for (const row of preserve) seed(...row);
  for (const actor of [a, b]) seed(key(actor, -3), 8, start - 1);
  assert.deepEqual(
    await send([a, b, expired, full, live, { ...mismatch, id: unrelated.id }]),
    [200, 200, 401, 429, 200, 401],
  );
  for (const [k, n, expires] of preserve)
    assert.deepEqual({ ...bucket(k) }, { n, expires });
  assert.equal(bucket(key(expired, 0)), undefined);
  for (const actor of [a, b]) {
    if (!previous) assert.equal(bucket(key(actor, -3)), undefined);
    assert.equal(bucket(key(actor, 0)).n, 1);
  }
  assert.equal(sql("select count(*) n from movements").get().n, 0);
});

test("different sessions and repeated tabs spend the same per-account quota exactly once", async (t) => {
  const { client, send, sql, seed, bucket, advance } = setup(t);
  const a = client(),
    b = client(a),
    c = { ...a, stream: {} },
    other = client();
  seed(key(a, -3), 1, start - 1);
  assert.deepEqual(await send([a, b, c, other]), [200, 200, 200, 200]);
  if (!previous) assert.equal(bucket(key(a, -3)), undefined);
  assert.equal(bucket(key(a, 0)).n, 3);
  sql("update limits set n=89 where k=?").run(key(a, 0));
  advance(30);
  const statuses = await send([a, b, c, other]);
  assert.equal(statuses.pop(), 200);
  assert.deepEqual(statuses.sort(), [200, 429, 429]);
  assert.equal(bucket(key(a, 0)).n, 90);
  assert.equal(bucket(key(other, 0)).n, 2);
  advance(60);
  assert.deepEqual(await send([a, b, c, other]), [200, 200, 200, 200]);
  assert.equal(bucket(key(a, 1)).n, 3);
  assert.equal(bucket(key(a, 0)).n, 90);
});

test("a failed prune leaves admission committed and cleanup recoverable", async (t) => {
  const { client, send, sql, seed, bucket, advance } = setup(t);
  const a = client(),
    b = client();
  seed(key(a, -3), 1, start - 1);
  sql(
    "create temp trigger simulate_gc_failure before delete on limits begin select raise(abort,'maintenance interrupted'); end",
  ).run();
  assert.deepEqual(await send([a, b]), [200, 200]);
  assert.equal(bucket(key(a, 0)).n, 1);
  assert.equal(bucket(key(a, -3)).n, 1);
  sql("drop trigger simulate_gc_failure").run();
  advance(30);
  assert.deepEqual(await send([a, b]), [200, 200]);
  assert.equal(bucket(key(a, 0)).n, 2);
  assert.equal(bucket(key(a, -3)).n, 1, "no second delete in this minute");
  advance(900);
  assert.deepEqual(await send([a, b]), [200, 200]);
  assert.equal(bucket(key(a, -3)), undefined);
  assert.equal(bucket(key(a, 15)).n, 1);
});

test("an isolated first read defers cleanup until the ordinary GC", async (t) => {
  const { client, send, seed, bucket, advance } = setup(t);
  const a = client(),
    b = client();
  seed(key(a, -3), 1, start - 1);
  assert.deepEqual(await send([a]), [200]);
  assert.equal(bucket(key(a, 0)).n, 1);
  assert.equal(bucket(key(a, -3)).n, 1);
  advance(30);
  assert.deepEqual(await send([a, b]), [200, 200]);
  assert.equal(bucket(key(a, 0)).n, 2);
  assert.equal(bucket(key(a, -3)).n, 1);
  advance(900);
  assert.deepEqual(await send([a, b]), [200, 200]);
  assert.equal(bucket(key(a, -3)), undefined);
  assert.equal(bucket(key(a, 0)), undefined);
  assert.equal(bucket(key(a, 15)).n, 1);
});
