// Local database. Exercise the real sync handler with a controllable result order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as uuid, createHash, createHmac } from "node:crypto";
import { api } from "../../nexus/api.mjs";
import { budget } from "../../nexus/economy.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const digest = (token) => createHash("sha256").update(token).digest("hex");
function setup(t, headroom) {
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
      { DB: db, meterInBatch: true, headroom },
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

test("parallel upgrades verify each slot, preserve the meter and consume no read quota", async (t) => {
  pin(t);
  const { db, raw, session, account, total } = setup(t);
  const a = account("A"),
    b = account("B"),
    disabled = account("disabled", 0);
  const upgrade = async (token) => {
    let id;
    const response = await api(
      new Request("https://example.test/api/live/check", {
        headers: { cookie: "__Host-ne3xs=" + token, "X-NE3XS-Client": "1" },
      }),
      {
        DB: db,
        meterInBatch: true,
        onActor: (u) => {
          id = u;
        },
      },
    );
    return [response.status, id];
  };
  const values = await Promise.all(
    [
      session(a),
      session(disabled),
      session(b),
      session(b, -1),
      uuid(),
      session(a),
    ].map(upgrade),
  );
  assert.deepEqual(values, [
    [200, a],
    [401, undefined],
    [200, b],
    [401, undefined],
    [401, undefined],
    [200, a],
  ]);
  assert.equal(total(), 6);
  assert.equal(raw.prepare("select count(*) n from limits").get().n, 0);
});

test("same actor, two tabs, two reply parents, no receipt crossover or duplicate writes", async (t) => {
  const minute = pin(t);
  const { db, raw, session, account, total } = setup(t);
  const viewer = account("reader"),
    other = account("other"),
    owner = account("owner");
  const tokens = [session(viewer), session(viewer)];
  const rows = [0, 1].map((i) => {
    const p = uuid();
    raw
      .prepare(
        "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)",
      )
      .run(p, owner);
    raw
      .prepare("insert into assignments values(?,?,?,unixepoch(),0)")
      .run(p, viewer, uuid());
    return { p, key: uuid(), body: "reply " + i };
  });
  let grouped = 0;
  const batch = db.batch;
  db.batch = (queries) => {
    const result = batch(queries);
    if (result[1]?.results[0]?.slot !== undefined) {
      grouped++;
      result[1].results.reverse();
      result[2].results.reverse();
    }
    return result;
  };
  async function post(token, { p, key, body }) {
    const origin = "https://example.test";
    const response = await api(
      new Request(origin + "/api/reply", {
        method: "POST",
        headers: {
          Origin: origin,
          cookie: "__Host-ne3xs=" + token,
          "X-NE3XS-Client": "1",
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ p, body, ask: 0 }),
      }),
      { DB: db, meterInBatch: true },
    );
    return { status: response.status, ...(await response.json()) };
  }
  const [a, b, c] = await Promise.all([
    post(tokens[0], rows[0]),
    post(tokens[1], rows[1]),
    post(session(other), rows[0]),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.notEqual(a.id, b.id);
  assert.equal(c.status, 404);
  const replay = await Promise.all([
    post(tokens[0], rows[1]),
    post(tokens[1], rows[0]),
    post(tokens[0], { ...rows[1], body: "different" }),
  ]);
  assert.deepEqual(
    replay.map((r) => r.id),
    [b.id, a.id, undefined],
  );
  assert.equal(replay[2].error, "KEY_CONFLICT");
  const limit = viewer + ":w" + minute;
  raw.prepare("update limits set n=59 where k=?").run(limit);
  const limited = await Promise.all(
    tokens.map((token, i) => post(token, rows[i])),
  );
  assert.deepEqual(limited.map((r) => r.status).sort(), [200, 429]);
  assert.equal(raw.prepare("select n from limits where k=?").get(limit).n, 60);
  assert.equal(raw.prepare("select count(*) n from responses").get().n, 2);
  for (const [i, id] of [a.id, b.id].entries()) {
    const row = raw
      .prepare("select p,u,body from responses where id=?")
      .get(id);
    assert.deepEqual(
      [row.p, row.u, row.body],
      [rows[i].p, viewer, rows[i].body],
    );
  }
  assert(grouped >= 3);
  assert.equal(total(), 8);
});

test("a burst excludes disabled accounts and tolerates an unconfirmed presence refresh", async (t) => {
  pin(t);
  const { db, raw, session, account, sync, total } = setup(t);
  const ids = Array.from({ length: 128 }, (_, i) => account("refresh" + i));
  const disabled = account("disabled", 0);
  const auth = [...ids, disabled].map((u) => session(u));
  raw.exec(
    "update users set seen=unixepoch()-12; insert or replace into config values('gc',unixepoch()+600)",
  );
  const prepare = db.prepare;
  let touched = 0;
  db.prepare = (q) => {
    const stmt = prepare(q);
    if (q.startsWith("update users not indexed set seen=")) {
      const all = stmt.all;
      stmt.all = () => {
        touched += all().results.length;
        return { results: [] }; // simulate a lost CAS confirmation, use the fallback path
      };
    }
    return stmt;
  };
  const reply = await Promise.all(auth.map((token) => sync(token)));
  assert.equal(reply.at(-1).status, 401);
  assert(
    reply
      .slice(0, -1)
      .every((r, i) => r.status === 200 && r.tags === "refresh" + i),
  );
  assert.equal(total(), 129);
  assert(touched > 0);
  assert.equal(
    raw
      .prepare(
        "select count(*) n from users where seen<unixepoch()-5 and active=0",
      )
      .get().n,
    1,
  );
});

test("an isolated read in a sustained HTTP burst shares the existing optional invitation cadence", async t => {
  pin(t);
  const { raw, account, session, sync, total } = setup(t, {
    enter(){}, leave(){}, read(){ return {goal:5, fan:3, wave:12}; }
  });
  const users = Array.from({ length: 256 }, () => session(account("warm")));
  const owner = account("owner"), first = account("first");
  const idle = account("idle"), volunteer = account("volunteer"), p = uuid();
  const read = session(idle), next = session(volunteer);
  raw.exec("insert or replace into config values('gc',unixepoch()+600)");
  raw.prepare("insert into request_meter values(?,62)").run(new Date().toISOString().slice(0,7));
  assert((await Promise.all(users.map(token => sync(token)))).every(r => r.status === 200));
  assert.equal(total(),318);
  raw.prepare("update users set mode='ask' where id=?").run(owner);
  // The handler's clock was pinned before the burst. Wall time spent
  // processing 256 requests must not make the six-second fixture younger.
  const at=Math.floor(Date.now()/1000);
  raw.prepare("update users set seen=? where id in (?,?)").run(at-6,idle,volunteer);
  assert.equal(raw.prepare("select count(*) n from users where seen=? and id in (?,?)")
    .get(at-6,idle,volunteer).n,2);
  raw.prepare("insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch()-30,unixepoch()+600,0)").run(p,owner);
  raw.prepare("insert into assignments values(?,?,?,unixepoch()-20,0)").run(p,first,"first");
  raw.prepare("insert into responses values(?,?,?,'reply',unixepoch()-10,null,0)").run(uuid(),p,first);
  const skipped = await sync(read);
  assert.equal(skipped.status,200);
  assert.equal(skipped.prompts.length,0);
  const offered = await sync(next);
  assert.equal(offered.status,200);
  assert.deepEqual(offered.prompts.map(r => r.id),[p]);
  // A first delivery is never suppressed, even between volunteer slots.
  const urgent = uuid();
  raw.prepare("insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)").run(urgent,owner);
  raw.prepare("insert into assignments values(?,?,?,unixepoch(),0)").run(urgent,idle,"recipient");
  assert.deepEqual((await sync(read)).prompts.map(r => r.id),[urgent]);
  assert.equal(total(),321);
});
