// Local database. Exercise the real sync handler with a controllable result order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as uuid, createHash, createHmac } from "node:crypto";
import { api } from "../../nexus/api.mjs";
import { budget } from "../../nexus/economy.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const digest = (token) => createHash("sha256").update(token).digest("hex");
function setup(t) {
  const db = migrateSQLite(database(null, checkpoint)),
    { raw } = db;
  t.after(() => raw.close());
  const secret = uuid() + uuid();
  raw.prepare("insert or replace into secrets values('alias',?)").run(secret);
  const sign = (value) =>
    createHmac("sha256", secret).update(value).digest("hex");
  function account(tag, active = 1) {
    const id = uuid();
    raw
      .prepare(
        "insert into users(id,created,age,mode,tags,active,seen) values(?,unixepoch(),1,'answer',?,?,unixepoch())",
      )
      .run(id, tag, active);
    return id;
  }
  function session(id, seconds = 600, token = uuid()) {
    raw
      .prepare("insert into sessions values(?,?,unixepoch()+?)")
      .run(digest(token), id, seconds);
    return token;
  }
  const sync = async (token, query = "") => {
    const response = await api(
      new Request("https://example.test/api/sync/events" + query, {
        headers: { cookie: "__Host-ne3xs=" + token, "X-NE3XS-Client": "1" },
      }),
      { DB: db, meterInBatch: true },
    );
    return { status: response.status, ...(await response.json()) };
  };
  const total = () =>
    raw.prepare("select sum(hits) hits from request_meter").get().hits;
  return { db, raw, account, session, sync, total, sign };
}
function pin(t) {
  t.mock.method(Math, "random", () => 0.5); // the 1% diagnostic sample runs independently
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  return Math.floor(now / 60000);
}

test("the quota and session map do not depend on database result order", async (t) => {
  pin(t);
  const { db, raw, account, session, sync, total, sign } = setup(t);
  let grouped = 0;
  const batch = db.batch;
  db.batch = (queries) => {
    const result = batch(queries);
    if (queries.length === 3 && result[1].results[0]?.slot !== undefined) {
      grouped++;
      result[1].results.reverse();
      result[2].results.reverse();
    }
    return result;
  };
  const accounts = Array.from({ length: 12 }, (_, i) => {
    const tag = "person-" + i,
      id = account(tag);
    return { tag, id, token: session(id) };
  });
  const { id } = accounts[0];
  const revoked = session(id);
  raw.prepare("delete from sessions where id=?").run(digest(revoked));
  const invalid = [
    session(id, -1),
    session(account("disabled", 0)),
    revoked,
    uuid(),
  ];
  const replies = await Promise.all(
    [...accounts.map((a) => a.token), ...invalid].map((token) => sync(token)),
  );
  assert(grouped > 0);
  for (const [index, { tag, id, token }] of accounts.entries()) {
    const row = replies[index];
    assert.equal(row.status, 200);
    assert.equal(row.tags, tag);
    assert.equal(row.local, sign("local:" + id));
    assert.equal(row.tabScope, sign("tabs:" + digest(token)));
  }
  for (const row of replies.slice(accounts.length)) {
    assert.equal(row.status, 401);
    assert.equal(row.local, undefined);
  }
  assert.equal(total(), replies.length);
});

test("the 90th read alone succeeds across duplicate tabs and sessions", async (t) => {
  const minute = pin(t);
  const { raw, account, session, sync, total } = setup(t);
  const user = account("reader"),
    a = session(user),
    b = session(user);
  const key = user + ":r" + minute;
  raw.prepare("insert into limits values(?,89,unixepoch()+120)").run(key);
  const rows = await Promise.all([a, a, b, b, a].map((token) => sync(token)));
  assert.deepEqual(rows.map((r) => r.status).sort(), [200, 429, 429, 429, 429]);
  assert.equal(raw.prepare("select n from limits where k=?").get(key).n, 90);
  assert.equal(total(), 5);
});

test("independent DB bindings, per-request budget and the ordinary single path", async (t) => {
  pin(t);
  const x = setup(t),
    y = setup(t);
  const token = x.session(x.account("first"));
  y.session(y.account("second"), 600, token);
  const date = new Date(),
    offset = 424996;
  x.raw
    .prepare("insert into request_meter values(?,?)")
    .run(date.toISOString().slice(0, 7), offset);
  const replies = await Promise.all(
    Array.from({ length: 16 }, (_, i) => (i % 2 ? x : y).sync(token)),
  );
  for (const [i, row] of replies.entries()) {
    assert.equal(row.tags, i % 2 ? "first" : "second");
    if (i % 2 === 0) assert.equal(row.pressure, 0);
  }
  const levels = replies
    .filter((_, i) => i % 2)
    .map((row) => row.pressure)
    .sort();
  assert.deepEqual(
    levels,
    Array.from({ length: 8 }, (_, i) => budget(offset + i + 1, 0, date)).sort(),
  );
  assert.equal((await y.sync(token)).tags, "second");
  assert.equal(x.total(), offset + 8);
  assert.equal(y.total(), 9);
});

test("a failed batch cannot authorize users or replay their quota writes", async (t) => {
  pin(t);
  const { db, account, session, sync, total, raw } = setup(t);
  const actor = session(account("offline"));
  let failures = 0;
  const batch = db.batch;
  db.batch = (queries) => {
    if (queries.length === 3) {
      failures++;
      throw Error("D1_ERROR: interrupted");
    }
    return batch(queries);
  };
  const rows = await Promise.all(Array.from({ length: 8 }, () => sync(actor)));
  assert(failures > 0);
  for (const row of rows) assert.equal(row.status, 503);
  assert.equal(raw.prepare("select count(*) n from limits").get().n, 0);
  assert.equal(total(), rows.length);
});
