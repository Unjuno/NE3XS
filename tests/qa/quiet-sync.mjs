// node --test tests/qa/quiet-sync.mjs
// VIRTUAL_DAY=1 node --test tests/qa/quiet-sync.mjs also advances 24h at 5s intervals.
// Real socket/API handlers, a local wire adapter and migrated SQLite.
// External writes deliberately omit the sockets' local notification feed.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { readFileSync } from "node:fs";
import { setImmediate as turn, setTimeout as wallDelay } from "node:timers/promises";
import {
  quietRead,
  rememberQuiet,
  watchQuiet,
  scheduleExtra,
} from "../../nexus/quiet.mjs";
import { api } from "../../nexus/api.mjs";
import { socket } from "../../nexus/socket.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const start = Date.UTC(2026, 11, 28),
  origin = "https://example.test";
function fixture(t, apis = ["Date"]) {
  t.mock.timers.enable({ apis, now: start });
  const DB = migrateSQLite(database(null, checkpoint));
  const sql = (q) => DB.raw.prepare(q);
  DB.raw.function("unixepoch", () => Math.floor(Date.now() / 1000));
  sql("insert or replace into config values('gc',unixepoch()+900)").run();
  sql("insert or replace into secrets values('alias',?)").run(uuid());

  const Base = Response,
    Pair = globalThis.WebSocketPair;
  t.after(() => {
    DB.raw.close();
    globalThis.Response = Base;
    if (Pair === undefined) delete globalThis.WebSocketPair;
    else globalThis.WebSocketPair = Pair;
  });
  globalThis.Response = class extends Base {
    constructor(body, options) {
      if (options?.status === 101) return options;
      super(body, options);
    }
  };
  globalThis.WebSocketPair = class {
    client = { events: {}, frames: [], closed: false };
    server = {
      accept() {},
      addEventListener: (event, fn) => {
        this.client.events[event] = fn;
      },
      send: (data) => this.client.frames.push(JSON.parse(data)),
      close: () => {
        this.client.closed = true;
        this.client.events.close?.();
      },
    };
  };

  function seed(lang = "ja", mode = "answer", keyId) {
    const id = uuid(),
      token = uuid(),
      sid = createHash("sha256").update(token).digest("hex");
    sql(
      "insert into users(id,created,age,mode,lang,seen) values(?,unixepoch()-200000,1,?,?,unixepoch())",
    ).run(id, mode, lang);
    // Synthetic public data exercises registration triggers, not WebAuthn.
    if (keyId) sql("insert into keys values(?,?,?,0)").run(keyId, id, uuid());
    sql("insert into sessions values(?,?,unixepoch()+2592000)").run(sid, id);
    return { id, sid, token };
  }
  async function connect(lang, mode, keyId, v2 = false) {
    const { id, sid, token } = seed(lang, mode, keyId);
    const headers = { Origin: origin, cookie: "__Host-ne3xs=" + token };
    const res = await socket(
      new Request(origin + "/api/live?q=1&ui=simple" + (v2 ? "&probe=2" : ""), {
        headers: { ...headers, Upgrade: "websocket" },
      }),
      { DB, batchUpgrade: true, ...(v2 ? { defer() {}, runTag: {} } : {}) },
    );
    assert.equal(res.status, 101);
    const wire = res.webSocket;
    let version = 0,
      seq = 0;
    async function read(expected = 200) {
      assert(!wire.closed);
      const key = ++seq;
      await wire.events.message({ data: JSON.stringify([key, 0, version]) });
      const reply = wire.frames.findLast(([n]) => n === key);
      assert(reply, "missing sync response");
      const [, status, body] = reply;
      assert.equal(status, expected, JSON.stringify(body));
      if (body?.v) version = body.v;
      return body;
    }
    async function external(path, data) {
      const res = await api(
        new Request(origin + "/api/" + path, {
          method: "POST",
          headers: {
            ...headers,
            "X-NE3XS-Client": "1",
            "Content-Type": "application/json",
            "Idempotency-Key": uuid(),
          },
          body: JSON.stringify(data),
        }),
        { DB, meterInBatch: true },
      );
      const result = await res.json();
      assert.equal(res.status, 200, JSON.stringify(result));
      return result;
    }
    return { id, sid, wire, read, external };
  }
  const tick = (seconds) => t.mock.timers.setTime(start + seconds * 1000);
  return { DB, seed, connect, sql, tick };
}

const round = (actors) => Promise.all(actors.map((c) => c.read()));
const post = {
  body: "ちょっと聞いて",
  context: [],
  lang: "ja",
  tag: "",
  kind: "adaptive",
  n: 3,
  priority: 0,
  bounty: 0,
  days: 1,
  fee: 0,
};
const rows = (b) => b.full?.prompts ?? b.p ?? [];

test("5s reads retain presence and charge the right per-account minute even on quiet deltas", async (t) => {
  const { connect, sql, tick } = fixture(t);
  const actors = await Promise.all(Array.from({ length: 8 }, () => connect()));
  for (let s = 0; s <= 65; s += 5) {
    tick(s);
    const results = await round(actors);
    for (const b of results) {
      if (!s) assert.equal(b.full.mode, "answer");
      assert.deepEqual(rows(b), []);
    }
    assert.equal(
      sql("select count(*) n from users where seen>=unixepoch()-45").get().n,
      actors.length,
    );
  }
  for (const { id } of actors) {
    for (const [minute, hits] of [
      [0, 12],
      [1, 2],
    ])
      assert.equal(
        sql("select n from limits where k=?").get(
          id + ":r" + (start / 60000 + minute),
        ).n,
        hits,
      );
  }
  assert.equal(
    sql("select sum(hits) n from request_meter").get().n,
    actors.length,
  );
  assert.equal(sql("select count(*) n from movements").get().n, 0);
});

test("an offer without a local hint reaches only the eligible socket on its next 5s read", async (t) => {
  const { connect, tick } = fixture(t);
  const owner = await connect("ja", "ask");
  const readers = await Promise.all([connect(), connect("en"), connect("en")]);
  await round(readers);
  tick(5);
  await round(readers);
  const { id } = await owner.external("prompt", post);
  assert(readers.every((c) => !c.wire.frames.some(([key]) => key === "dirty")));
  tick(10);
  const [match, ...others] = await round(readers);
  assert.deepEqual(
    rows(match).map((p) => p.id),
    [id],
  );
  for (const b of others) assert.deepEqual(rows(b), []);
});

test("a mode reset wakes routing for an unanswered root and leaves ask-mode accounts out", async (t) => {
  const { connect, tick, sql } = fixture(t);
  const owner = await connect("ja", "ask"),
    a = await connect(),
    b = await connect("en");
  await round([a, b]);
  tick(5);
  await round([a, b]);
  await a.external("mode", { mode: "ask", lang: ["ja"], tags: "" });
  const { id } = await owner.external("prompt", post);
  assert.equal(
    sql("select count(*) n from assignments where p=?").get(id).n,
    0,
  );
  await b.external("mode", { mode: "answer", lang: ["ja"], tags: "" });
  tick(10);
  const [withdrawn, joined] = await round([a, b]);
  assert.equal((withdrawn.full ?? withdrawn.m).mode, "ask");
  assert.deepEqual(rows(withdrawn), []);
  assert.deepEqual(
    rows(joined).map((p) => p.id),
    [id],
  );
  assert.equal(
    sql("select count(*) n from waiting_first where pending=?").get(id).n,
    0,
  );
});

test("concurrent logout, reassignment and quota stop leave another reader active", async (t) => {
  const { connect, tick, sql } = fixture(t);
  const group = await Promise.all(Array.from({ length: 5 }, () => connect()));
  const [gone, moved, limited, ok, other] = group;
  await round(group);
  tick(5);
  await round(group);
  await gone.external("logout", {});
  sql("update sessions set u=? where id=?").run(other.id, moved.sid);
  const bucket = (id) => id + ":r" + start / 60000;
  sql("update limits set n=90 where k=?").run(bucket(limited.id));
  tick(10);
  await Promise.all([
    gone.read(401),
    moved.read(401),
    limited.read(429),
    ok.read(),
  ]);
  assert.deepEqual(
    group.map((c) => c.wire.closed),
    [true, true, true, false, false],
  );
  assert.equal(sql("select n from limits where k=?").get(bucket(ok.id)).n, 3);
  assert.equal(
    sql("select n from limits where k=?").get(bucket(limited.id)).n,
    90,
  );
});

test("quiet readers observe the monthly stop on the next budget sample", async (t) => {
  const { connect, tick, sql } = fixture(t);
  const group = await Promise.all(Array.from({ length: 4 }, () => connect()));
  await round(group);
  tick(55);
  await round(group);
  sql("update request_meter set hits=425001").run();
  tick(60);
  for (const b of await round(group)) assert.equal((b.full ?? b.m).pressure, 3);
  assert(group.every((c) => c.wire.closed));
  assert.equal(sql("select sum(hits) n from request_meter").get().n, 425001);
});

test("credential changes refresh only the owning reader's keys without a local hint", async (t) => {
  const { connect, sql, tick } = fixture(t);
  const [one, two, added] = [uuid(), uuid(), uuid()];
  const actors = await Promise.all([
    connect("ja", "answer", one),
    connect("ja", "answer", two),
  ]);
  const init = await round(actors);
  assert.deepEqual(
    init.map((b) => b.full.keys),
    [[one], [two]],
  );
  tick(5);
  await round(actors);
  sql("insert into keys values(?,?,?,0)").run(added, actors[0].id, uuid());
  tick(10);
  const changes = await round(actors);
  assert.deepEqual(
    (changes[0].full ?? changes[0].m).keys.sort(),
    [one, added].sort(),
  );
  sql("delete from keys where id=?").run(one);
  tick(15);
  const removed = await round(actors);
  assert.deepEqual((removed[0].full ?? removed[0].m).keys, [added]);
  const other = JSON.stringify(actors[1].wire.frames);
  assert(!other.includes(added) && !other.includes(one));
  assert.equal(
    sql("select count(*) n from limits where n=4 and k like '%:r%'").get().n,
    2,
  );
});

test("an early empty read cannot delay the five-second sweep for an unassigned root", async (t) => {
  const { connect, sql, tick } = fixture(t);
  const owner = await connect("ja", "ask");
  const reader = await connect("ja", "answer", uuid());
  const root = uuid();
  await reader.read();
  tick(4);
  assert.deepEqual(rows(await reader.read()), []);
  // Simulate the gap after a post commits but before its initial dispatch.
  sql(
    "insert into prompts values(?,?,'hello','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)",
  ).run(root, owner.id);
  tick(5);
  assert.deepEqual(
    rows(await reader.read()).map((p) => p.id),
    [root],
  );
  assert.equal(
    sql("select count(*) n from assignments where u=? and p=?").get(
      reader.id,
      root,
    ).n,
    1,
  );
});

if (process.env.VIRTUAL_DAY === "1") {
  test("eight registered readers keep their original sockets, presence and read quotas for a virtual day", async (t) => {
    const { connect, sql, tick } = fixture(t);
    const keys = Array.from({ length: 8 }, () => uuid());
    const actors = await Promise.all(
      keys.map((k) => connect("ja", "answer", k)),
    );
    const current = sql(
      "select count(*) n from users where active=1 and seen>=unixepoch()-45",
    );
    const limits = sql("select count(*) n from limits where k like '%:r%'");
    const bucket = sql("select n from limits where k=?");
    let rounds = 0,
      peak = 0;
    for (let s = 0; s <= 86400; s += 5) {
      tick(s);
      const frames = await round(actors);
      rounds++;
      assert.equal(current.get().n, actors.length, "presence at second " + s);
      for (const [i, b] of frames.entries()) {
        if (!s) assert.deepEqual(b.full.keys, [keys[i]]);
        assert.equal(rows(b).length, 0);
        actors[i].wire.frames.length = 0;
      }
      if (s % 60 === 0) {
        const minute = (start / 1000 + s) / 60;
        for (const { id } of actors) {
          assert.equal(bucket.get(id + ":r" + minute).n, 1);
          if (s) assert.equal(bucket.get(id + ":r" + (minute - 1)).n, 12);
        }
        peak = Math.max(peak, limits.get().n);
      }
    }
    assert.equal(rounds, 17281);
    assert.equal(peak, 3 * actors.length);
    assert.equal(
      sql("select sum(hits) n from request_meter").get().n,
      actors.length,
    );
    assert.equal(sql("select count(*) n from movements").get().n, 0);
    // Each 900-second lease comes due in this empty market. The last
    // tick at 24h should advance it, and JST midnight must still count.
    assert.equal(
      sql("select v from config where k='gc'").get().v,
      Date.now() / 1000 + 900,
    );
    assert.equal(
      sql(
        "select dau from owner_daily where day_jst=date(unixepoch(),'unixepoch','+9 hours')",
      ).get().dau,
      actors.length,
    );
    assert(actors.every((a) => !a.wire.closed));
    t.diagnostic(
      JSON.stringify({
        actors: actors.length,
        rounds,
        frames: rounds * actors.length,
        peakReadBuckets: peak,
      }),
    );
  });
}

test("an authenticated reader can return after the 45s lease without crediting idle time", async (t) => {
  const { connect, sql, tick } = fixture(t);
  const users = await Promise.all([connect(), connect(), connect()]);
  await round(users);
  const present = sql(
    "select count(*) n from users where active=1 and mode='answer' and seen>=unixepoch()-45",
  );
  tick(50);
  assert.equal(present.get().n, 0);
  sql("update sessions set expires=unixepoch() where id=?").run(users[1].sid);
  const [active] = await Promise.all([users[0].read(), users[1].read(401)]);
  assert.equal(typeof active, "number");
  assert.equal(present.get().n, 1);
  assert.equal(
    sql("select seen from users where id=?").get(users[0].id).seen,
    Date.now() / 1000,
  );
  assert.equal(sql("select count(*) n from movements").get().n, 0);
  assert.equal(
    sql("select coalesce(sum(s),0) n from daily_scratch").get().n,
    0,
  );
});

test("a returning reader must sweep unserved work even if the prior lease has expired", async (t) => {
  const { connect, sql, tick } = fixture(t);
  const reader = await connect(),
    owner = await connect("ja", "ask");
  await reader.read();
  tick(50);
  const { id } = await owner.external("prompt", post);
  assert.equal(
    sql("select count(*) n from assignments where p=?").get(id).n,
    0,
  );
  assert.deepEqual(
    rows(await reader.read()).map((p) => p.id),
    [id],
  );
});

test("a rising budget level sends a versioned delta, then normal reads recover metadata and honor the stop", async (t) => {
  const { connect, sql, tick } = fixture(t);
  const actors = await Promise.all([connect(), connect()]);
  const initial = await round(actors);
  const meter = sql("update request_meter set hits=?");
  for (const [seconds, hits, pressure] of [
    [60, 300000, 1],
    [120, 380000, 2],
  ]) {
    meter.run(hits);
    tick(seconds);
    const frames = await round(actors);
    for (const [index, f] of frames.entries()) {
      assert.equal(f.b, initial[index].v + pressure - 1);
      assert.equal(f.v, f.b + 1);
      assert.deepEqual(f.m, { pressure });
    }
    tick(seconds + 5);
    for (const b of await round(actors)) assert.equal(typeof b, "number");
  }
  tick(180);
  meter.run(2);
  for (const f of await round(actors)) {
    assert.equal(f.m.pressure, 0);
    assert.equal(f.m.mode, "answer");
    assert.equal(f.b, 3);
  }
  tick(240);
  meter.run(425001);
  for (const f of await round(actors)) assert.equal(f.m.pressure, 3);
  assert(actors.every((a) => a.wire.closed));
  assert.equal(sql("select sum(hits) n from request_meter").get().n, 425001);
});

// Observe the detached timer separately from the socket read window.
// Step in sub-second increments so late results can be distinguished
// from on-time checks without assuming a particular timer interval.
function probes(t) {
  const { DB, seed, sql } = fixture(t, ["Date", "setTimeout"]);
  const headroom = { enter() {}, leave() {}, read: () => ({ goal: 1 }) };
  function reader() {
    const { id, sid } = seed();
    const me = sql(`select *,
      coalesce((select v from config where k='premium'),0) premium,
      coalesce((select v from config where k='erasure_epoch'),0) erased
      from users where id=?`).get(id);
    const stream = { stamp: "empty" },
      frames = [];
    const env = {
      DB,
      socketActor: id,
      pressure: 0,
      headroom,
      feed: { localHint: true },
      defer: () => {},
    };
    rememberQuiet(
      stream,
      sid,
      me,
      {
        pressure: 0,
        prompts: [],
        replies: [],
        events: [],
        history: [],
      },
      Date.now() / 1000,
    );
    const watch = (checked = Date.now(), v2 = false) =>
      watchQuiet(env, stream, checked, (offset) => frames.push(offset), v2);
    return { id, sid, stream, env, frames, watch };
  }
  async function advance(ms) {
    for (let i = 0; i < ms; i += 100) {
      t.mock.timers.tick(Math.min(ms - i, 100));
      await turn();
    }
  }
  return { DB, sql, seed, reader, advance };
}

test("a shared check never renews presence or consumes quota and isolates cancellation, revocation and expiry", async (t) => {
  const { sql, reader, advance } = probes(t);
  const [ok, stopped, revoked, expired, moved] = Array.from(
    { length: 5 },
    reader,
  );
  ok.watch();
  const cancel = stopped.watch();
  for (const actor of [revoked, expired, moved]) actor.watch();
  cancel();
  sql("delete from sessions where id=?").run(revoked.sid);
  sql("update sessions set expires=unixepoch() where id=?").run(expired.sid);
  sql("update sessions set u=? where id=?").run(ok.id, moved.sid);
  const before = sql("select total_changes() n").get().n;
  await advance(5000);
  assert(ok.frames.length > 0);
  await advance(45000);
  assert(ok.frames.every((offset) => offset > 5000 && offset <= 20000));
  assert.deepEqual(stopped.frames, []);
  for (const actor of [revoked, expired, moved])
    assert.deepEqual(actor.frames, [0]);
  assert.equal(sql("select total_changes() n").get().n, before);
  assert.equal(
    sql("select count(*) n from users where seen>=unixepoch()-45").get().n,
    0,
  );
});

test("a probe cannot outlive the next budget check or cover an unassigned first invitation", async (t) => {
  const { sql, reader, seed, advance } = probes(t);
  const owner = seed("ja", "ask");
  const a = reader();
  assert.equal(a.watch(Date.now() - 55000), undefined);
  a.watch(Date.now() - 52000);
  await advance(5000);
  assert(a.frames.length > 0);
  assert(a.frames.every((offset) => offset > 5000 && offset <= 8000));
  const b = reader();
  b.watch();
  sql(
    "insert into prompts values(?,?,'hello','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)",
  ).run(uuid(), owner.id);
  assert.equal(sql("select count(*) n from waiting_first").get().n, 1);
  await advance(20000);
  assert(!b.frames.some((offset) => offset > 0));
  assert(!a.frames.some((offset) => offset > 8000));
});

test("a late timer or DB error leaves the ordinary poll in force", async (t) => {
  const { reader, advance } = probes(t);
  const a = reader();
  a.watch();
  t.mock.timers.tick(7000);
  await turn();
  assert.deepEqual(a.frames, []);
  const b = reader();
  const fail = t.mock.fn(() => {
    throw Error("D1 unavailable");
  });
  b.env.DB = { prepare: fail };
  b.watch();
  await advance(20000);
  assert(fail.mock.callCount() > 0);
  assert.deepEqual(b.frames, []);
});

test("a result arriving after cancellation or a stalled lookup cannot grant coverage", async (t) => {
  const { DB, reader, advance } = probes(t);
  for (const reason of ["cancel", "delay"]) {
    const a = reader();
    const blocked = Promise.withResolvers();
    let started = false;
    a.env.DB = {
      prepare(query) {
        const stmt = DB.prepare(query);
        const first = stmt.first;
        stmt.first = async () => {
          started = true;
          const snapshot = first();
          await blocked.promise;
          return snapshot;
        };
        return stmt;
      },
    };
    const cancel = a.watch();
    for (let i = 0; i < 50 && !started; i++) await advance(100);
    assert(started);
    if (reason === "cancel") cancel();
    else await advance(5000);
    blocked.resolve();
    await turn();
    assert.deepEqual(a.frames, [], reason);
  }
});

test("a real read at 24 hours observes the EMP transfer eligibility transition", async (t) => {
  const { connect, sql, tick } = fixture(t);
  const actor = await connect();
  sql("update users set created=unixepoch()-86400+7 where id=?").run(actor.id);
  assert.equal((await actor.read()).full.transferUnlocked, false);
  tick(5);
  assert.equal(typeof (await actor.read()), "number");
  tick(7);
  const changed = await actor.read();
  assert.equal((changed.m ?? changed.full)?.transferUnlocked, true);
  assert.equal(sql("select count(*) n from movements").get().n, 0);
});

test("change checks stop at EMP maturity and leave ten seconds for a real presence update", async (t) => {
  const { reader, sql, advance } = probes(t);
  const a = reader(),
    b = reader();
  for (const actor of [a, b]) {
    const me = sql(
      "select *,coalesce((select v from config where k='premium'),0) premium,coalesce((select v from config where k='erasure_epoch'),0) erased from users where id=?",
    ).get(actor.id);
    if (actor === a) me.created = me.seen - 86400 + 7;
    else me.seen -= 27;
    rememberQuiet(
      actor.stream,
      actor.sid,
      me,
      { pressure: 0, prompts: [], replies: [], events: [], history: [] },
      Date.now() / 1000,
    );
    actor.watch();
  }
  await advance(21000);
  assert(a.frames.length && a.frames.every((x) => x > 5000 && x <= 7000));
  assert(b.frames.length && b.frames.every((x) => x > 5000 && x <= 8000));
});

// Count actual executions of the SQLite table-valued function's input.
// A NULL membership result alone would not prove a join was skipped.
function countMembership(DB) {
  const prepare = DB.prepare;
  let scans = 0;
  DB.raw.function("qa_payload", (value) => {
    scans++;
    return value;
  });
  DB.prepare = (text) =>
    prepare(text.replace("json_each(?) q", "json_each(qa_payload(?)) q"));
  return () => scans;
}

test("a sealed group executes one full membership check and three cheap checks across positive heartbeats", async (t) => {
  const { DB, sql, reader, advance } = probes(t);
  const scans = countMembership(DB);
  const group = Array.from({ length: 12 }, reader);
  sql("update config set v=0 where k='metrics_start'").run();
  for (const a of group) a.watch();
  await advance(4000);
  assert.equal(scans(), 1);
  const total = sql("select total_changes() n");
  const before = total.get().n;
  sql("update users set seen=unixepoch()").run();
  await advance(16000);
  assert.equal(total.get().n - before, group.length);
  assert.equal(scans(), 1);
  for (const a of group) {
    assert.equal(a.frames.length, 4);
    assert(a.frames.every((offset) => offset > 5000 && offset <= 20000));
  }
});

test("expiry with no write forces a full check and wakes only the expired member", async (t) => {
  const { DB, sql, reader, advance } = probes(t);
  const scans = countMembership(DB);
  const expired = reader(),
    active = reader();
  sql("update sessions set expires=unixepoch()+11 where id=?").run(expired.sid);
  expired.watch();
  active.watch();
  await advance(8000);
  assert.equal(scans(), 1);
  assert.equal(expired.frames.length, 2);
  await advance(4000);
  assert.equal(scans(), 2);
  assert.equal(expired.frames.at(-1), 0);
  assert.equal(active.frames.length, 3);
  assert(active.frames.every((offset) => offset > 5000));
});

test("all membership changes invalidate independently, including REPLACE and indirect stream updates", async (t) => {
  const { DB, sql, reader, advance } = probes(t);
  const scans = countMembership(DB);
  const epoch = sql("select v from config where k='quiet_epoch'");
  const mutations = [
    ["delete from sessions where u=?"],
    ["update sessions set expires=unixepoch() where u=?"],
    ["update sessions set u=? where id=?", (a, b) => [b.id, a.sid]],
    [
      "insert or replace into sessions values(?,?,unixepoch()+60)",
      (a, b) => [a.sid, b.id],
    ],
    [
      "insert or replace into users(id,created,age,mode,seen) values(?,unixepoch(),1,'ask',unixepoch())",
    ],
    ["update users set mode='ask' where id=?"],
    ["update users set seen=0 where id=?"],
    ["update users set seen=null where id=?"],
    ["update users set lang='es' where id=?"],
    ["update users set tags='art' where id=?"],
    ["update users set cap=2 where id=?"],
    ["update users set stream_rev=stream_rev+1 where id=?"],
    ["insert into keys values(?,?,'key',0)", (a) => [uuid(), a.id]],
    ["insert into user_events(u,at) values(?,unixepoch())"],
    ["update user_events set u=? where u='fixture'"],
    ["update users set active=0 where id=?"],
  ];
  const group = mutations.map(() => reader());
  const steady = reader();
  sql("insert into user_events(u,at) values('fixture',unixepoch())").run();
  for (const a of [...group, steady]) a.watch();
  await advance(8000);
  assert.equal(scans(), 1);
  for (const [i, [text, args]] of mutations.entries()) {
    const before = epoch.get().v;
    sql(text).run(...(args ? args(group[i], steady) : [group[i].id]));
    assert.notEqual(epoch.get().v, before, text);
  }
  await advance(4000);
  assert.equal(scans(), 2);
  for (const [i, a] of group.entries()) {
    assert.equal(a.frames.length, 3, mutations[i][0]);
    assert.equal(a.frames.at(-1), 0, mutations[i][0]);
  }
  // Erasure also invalidates the global condition. No other grants.
  assert.equal(steady.frames.length, 2);
});

test("a valid generation cannot extend quiet time through a global GC deadline", async (t) => {
  const { DB, sql, reader, advance } = probes(t);
  const scans = countMembership(DB);
  const a = reader();
  a.watch();
  await advance(4000);
  assert.equal(a.frames.length, 1);
  sql("update config set v=unixepoch() where k='gc'").run();
  await advance(16000);
  assert.equal(scans(), 1);
  assert.equal(a.frames.length, 1);
});

test("removing 0046 during a watch forces full membership checks, including on the previous schema", async (t) => {
  const { DB, sql, reader, advance } = probes(t);
  const scans = countMembership(DB);
  const a = reader(),
    b = reader();
  a.watch();
  b.watch();
  await advance(8000);
  assert.equal(scans(), 1);
  const migration = readFileSync("drizzle/0046_quiet_wakeup.sql", "utf8");
  const rollback = readFileSync(
    "scripts/rollback/0046_quiet_wakeup.sql",
    "utf8",
  );
  DB.raw.exec(rollback);
  assert.equal(
    sql("select count(*) n from sqlite_master where name like 'quiet_%'").get()
      .n,
    0,
  );
  sql("delete from sessions where id=?").run(a.sid);
  await advance(8000);
  assert.equal(scans(), 3);
  assert.equal(a.frames.at(-1), 0);
  assert.equal(b.frames.length, 4);
  b.watch();
  await advance(16000);
  assert.equal(scans(), 7);
  assert.equal(b.frames.length, 8);
  DB.raw.exec(migration);
  assert.deepEqual(sql("pragma foreign_key_check").all(), []);
  assert.equal(sql("pragma integrity_check").get().integrity_check, "ok");
});

test("v2 hints expire by 28s, do not count as reads and never cover a revoked session", async (t) => {
  const { reader, sql, advance } = probes(t);
  const a = reader(),
    b = reader();
  const calls = async () => {
    const answers = [a, b].map((r) => quietRead(r.env, r.stream, false, true));
    await advance(300);
    return Promise.all(answers);
  };
  assert.deepEqual(await calls(), [true, true]);
  const read = sql("select sum(n) n from limits where k like '%:r%'");
  assert.equal(read.get().n, 2);
  const seen = sql("select max(seen) n from users").get().n;
  for (const r of [a, b]) r.watch(Date.now(), true);
  await advance(20500);
  assert.equal(a.frames.length, 5);
  sql("delete from sessions where id=?").run(a.sid);
  await advance(8500);
  assert.equal(a.frames.at(-1), 0);
  assert.equal(b.frames.length, 6);
  assert.equal(b.frames.at(-1), 28000);
  assert.equal(sql("select max(seen) n from users").get().n, seen);
  assert.equal(read.get().n, 2);
  assert.deepEqual(await calls(), [false, true]);
  assert.equal(read.get().n, 3);
  assert.equal(sql("select seen from users where id=?").get(a.id).seen, seen);
  assert(sql("select seen from users where id=?").get(b.id).seen > seen);
});

test("v2 never reuses an admission with a short session, a changed actor or exhausted quota", async (t) => {
  const { reader, sql, advance } = probes(t);
  const a = reader(),
    b = reader(),
    c = reader(),
    d = reader();
  sql("update sessions set expires=unixepoch()+32 where id=?").run(a.sid);
  sql("update sessions set u=? where id=?").run(d.id, b.sid);
  sql("insert into limits values(?,90,unixepoch()+120)").run(
    c.id + ":r" + Math.floor(Date.now() / 60000),
  );
  const jobs = [a, b, c, d].map((r) => quietRead(r.env, r.stream, false, true));
  await advance(300);
  assert.deepEqual(await Promise.all(jobs), [false, false, false, true]);
  assert.equal(
    sql("select sum(n) n from limits where k like '%:r%'").get().n,
    91,
  );
  sql("update config set v=unixepoch() where k='gc'").run();
  d.watch(Date.now(), true);
  await advance(30000);
  assert.deepEqual(d.frames, []);
});

test("large-room secondary work rotates, recovers, and never hides a pending first invitation", async (t) => {
  const { reader, sql, seed, advance } = probes(t);
  const owner = seed("ja", "ask");
  const a = reader();
  const env = { ...a.env, stream: a.stream };
  env.feed.subscribers = 2048;
  const now = Date.now() / 1000;
  for (let i = 0; i < 255; i++) assert(scheduleExtra(env, now));
  for (let j = 0; j < 4; j++) {
    let chosen = 0;
    for (let i = 0; i < 64; i++) chosen += Number(scheduleExtra(env, now));
    assert.equal(chosen, 1);
  }
  assert(scheduleExtra({ ...env, DB: {} }, now));
  assert(
    scheduleExtra(
      { ...env, feed: { localHint: true, subscribers: 2047 } },
      now,
    ),
  );
  sql(
    "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)",
  ).run(uuid(), owner.id);
  a.watch(Date.now(), true);
  await advance(4600);
  assert.deepEqual(a.frames, []);
  assert(scheduleExtra(env, now + 6));
});

test("v2 can cover a full wave only until the next expansion, never the actual recipient", async (t) => {
  const { reader, seed, sql, advance } = probes(t);
  const owner = seed("ja", "ask"), free = reader(), recipient = reader();
  const p = uuid(), other = seed();
  sql("insert into prompts values(?,?,'test','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)").run(p, owner.id);
  const assign = sql("insert into assignments values(?,?,?,unixepoch(),0)");
  assign.run(p, recipient.id, uuid());
  const read = async () => {
    const result = quietRead(free.env, free.stream, false, true);
    await advance(300);
    return result;
  };
  assert.equal(await read(), false);
  assign.run(p, other.id, uuid());
  assign.run(p, seed().id, uuid());
  assert.equal(await read(), true);
  free.watch(Date.now(), true);
  recipient.watch(Date.now(), true);
  await advance(12200);
  assert.deepEqual(recipient.frames, [0]);
  assert.deepEqual(free.frames, [9000, 13000]);
  assert.equal(await read(), true);
  sql("update assignments set skip=1 where p=? and u=?").run(p, other.id);
  assert.equal(await read(), false);
  sql("update assignments set skip=0 where p=? and u=?").run(p, other.id);
  await advance(3000);
  assert.equal(await read(), false);
  for (let i = 0; i < 3; i++) assign.run(p, seed().id, uuid());
  assert.equal(await read(), true);
  await advance(30000);
  assert.equal(await read(), false);
  for (let i = 0; i < 4; i++) assign.run(p, seed().id, uuid());
  assert.equal(await read(), true);
  await advance(15000);
  assert.equal(await read(), false);
});

test("v2 real reads respect wave lease, first invitation, 64-reader floor and expiry", async (t) => {
  const { reader, seed, sql, advance } = probes(t);
  const owner = seed("ja", "ask"), free = reader(), p = uuid();
  const pool = Array.from({ length: 62 }, () => seed());
  const read = async () => {
    const result = quietRead(free.env, free.stream, false, true);
    await advance(300);
    return result;
  };
  sql("insert into prompts values(?,?,'test','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)").run(p, owner.id);
  sql("insert or replace into config values('wave_lease',unixepoch()+1)").run();
  sql("insert into assignments values(?,?,?,unixepoch(),0)").run(p, pool[0].id, uuid());
  assert.equal(await read(), false);
  seed();
  assert.equal(await read(), true);
  await advance(1000);
  assert.equal(await read(), false);
  sql("update assignments set skip=1 where p=?").run(p);
  sql("insert or replace into config values('wave_lease',unixepoch()+1)").run();
  assert.equal(await read(), false);
  assert.equal(sql("select sum(n) n from limits where k like '%:r%'").get().n, 1);
});

test("one admission alarm per execution-owned group, with independent debits", async (t) => {
  const { sql, reader, advance } = probes(t);
  const clients = Array.from({ length: 128 }, reader);
  const runTag = {};
  const clock = globalThis.setTimeout;
  let alarms = 0;
  globalThis.setTimeout = (...args) => {
    if (args[1] === 6000) alarms++;
    return clock(...args);
  };
  try {
    const jobs = clients.map((c, i) => {
      c.env.runTag = i === 127 ? {} : runTag;
      return quietRead(c.env, c.stream, false, true);
    });
    assert.equal(alarms, 1);
    await advance(300);
    assert((await Promise.all(jobs)).every(r => r === true));
    assert.equal(sql("select count(*) n from limits where n=1").get().n, clients.length);
    await advance(6200);
  } finally {
    globalThis.setTimeout = clock;
  }
});

test("a stalled shared admission fails closed for everyone in that execution", async (t) => {
  const { reader, advance, sql } = probes(t);
  const clients = [reader(), reader()];
  const runTag = {};
  const DB = { prepare() { return { bind: () => ({ all: () => new Promise(() => {}) }) }; } };
  const jobs = clients.map((c) => {
    Object.assign(c.env, { DB, runTag });
    return assert.rejects(quietRead(c.env, c.stream, false, true), /read window expired/);
  });
  await advance(6100);
  await Promise.all(jobs);
  assert.equal(sql("select count(*) n from limits").get().n, 0);
});

test("v2 keeps shared and independent execution owners separate through cancellation", async (t) => {
  const { reader, advance, sql } = probes(t);
  const [a, b, c] = Array.from({ length: 3 }, reader);
  a.env.runTag = b.env.runTag = {};
  c.env.runTag = {};
  a.watch(Date.now(), true);
  const cancel = b.watch(Date.now(), true);
  c.watch(Date.now(), true);
  await advance(4200);
  cancel();
  sql("delete from sessions where id=?").run(c.sid);
  await advance(27500);
  assert.equal(a.frames.length, 6);
  assert.equal(b.frames.length, 1);
  assert.deepEqual(c.frames, [9000, 0]);
});

if (process.env.VIRTUAL_DAY === "1") {
  test("v2 deadlines across one virtual day preserve real reads, expiry and the daily boundary", async (t) => {
    const { connect, sql } = fixture(t, ["Date", "setTimeout"]);
    async function drive(job) {
      let done = false;
      const result = job.finally(() => {
        done = true;
      });
      for (let j = 0; !done && j < 1000; j++) {
        if (j >= 4) await wallDelay(1);
        else await turn();
        if (!done) t.mock.timers.tick(j >= 4 ? 1 : 10);
      }
      assert(done, "operation stalled");
      return result;
    }
    const actors = await drive(
      Promise.all(
        Array.from({ length: 8 }, () => connect("ja", "answer", uuid(), true)),
      ),
    );
    const seen = sql("select unixepoch()-min(seen) age from users");
    const total = sql("select sum(n) n from limits where k like '%:r%'");
    const debits = sql(
      "select coalesce(sum(n),0) n from limits where k in (?,?)",
    );
    const end = start + 86400000;
    let admissions = 0,
      proofs = 0,
      maxAge = 0;
    for (const a of actors) {
      a.next = start;
      a.seq = 0;
    }
    while (Date.now() < end) {
      for (const a of actors) {
        for (const [tag, key, offset] of a.wire.frames) {
          if (tag !== "quiet") continue;
          assert.equal(key, a.seq);
          assert(offset > 5000 && offset <= 28000);
          assert(a.issued + offset <= Date.now() + 5000);
          a.next = Math.max(a.next, a.issued + offset);
          proofs++;
        }
        a.wire.frames.length = 0;
      }
      const due = actors.filter((a) => a.next <= Date.now());
      if (due.length) {
        const before = total.get().n ?? 0;
        const issued = Date.now(),
          minute = Math.floor(issued / 60000);
        // A request may cross a UTC minute during the real async digest or
        // fall back after the batch clock changes. Verify each actor once.
        const count = ({ id }) =>
          debits.get(id + ":r" + minute, id + ":r" + (minute + 1)).n;
        const counts = due.map(count);
        for (const a of due) {
          a.seq++;
          a.issued = issued;
        }
        const frames = await drive(round(due));
        assert(frames.every((b) => !rows(b).length));
        assert(Math.floor(Date.now() / 60000) <= minute + 1);
        for (const [i, actor] of due.entries()) {
          assert.equal(count(actor), counts[i] + 1, "one read per actor");
          if (Math.floor(Date.now() / 60000) === minute)
            assert.equal(
              debits.get(actor.id + ":r" + minute, null).n,
              counts[i] + 1,
            );
        }
        assert(total.get().n <= before + due.length);
        admissions += due.length;
        for (const a of due) a.next = Date.now() + 5000;
      }
      maxAge = Math.max(maxAge, seen.get().age);
      assert(maxAge <= 35);
      t.mock.timers.tick(Math.min(250, end - Date.now()));
      await turn();
    }
    assert.equal(Date.now(), end);
    assert(actors.every((a) => !a.wire.closed));
    assert(proofs > admissions && admissions < actors.length * 4320);
    assert.equal(
      sql("select sum(hits) n from request_meter").get().n,
      actors.length,
    );
    assert.equal(sql("select count(*) n from movements").get().n, 0);
    assert.equal(
      sql("select count(*) n from owner_daily where dau=?").get(actors.length)
        .n,
      2,
    );
    assert(
      sql("select v from config where k='gc'").get().v > Date.now() / 1000 - 30,
    );
    t.diagnostic(
      JSON.stringify({ actors: actors.length, admissions, proofs, maxAge }),
    );
  });
}

// Repeating one session in several tabs forces separate sealed cohorts.
// Observe the bound generation queries independently of membership checks.
function generationProbes(t) {
  const f = probes(t);
  const { DB, reader } = f;
  const a = reader(), b = reader();
  a.env.runTag = b.env.runTag = {};
  const prepare = DB.prepare, calls = [];
  const gate = {};
  DB.prepare = (text) => {
    const stmt = prepare(text);
    if (!text.includes("end membership")) return stmt;
    const { bind, first } = stmt;
    stmt.bind = (...args) => {
      const empty = args.at(-1) === null;
      calls.push({ empty, expires: args.at(-2) });
      if (empty && gate.wait) {
        const wait = gate.wait;
        stmt.first = async () => {
          const snapshot = first();
          await wait;
          return snapshot;
        };
      }
      return bind.apply(stmt, args);
    };
    return stmt;
  };
  const watch = (client) => client.watch(Date.now(), true);
  return { ...f, a, b, watch, calls, gate };
}

test("v2 cohorts share only generation checks, using minimum expiry and independent revocation", async (t) => {
  const { a, b, sql, watch, calls, advance } = generationProbes(t);
  const expires = Date.now() / 1000 + 20;
  sql("update sessions set expires=? where id=?").run(expires, b.sid);
  watch(a);
  watch(b);
  watch(a);
  await advance(8200);
  assert.deepEqual(calls.map((x) => x.empty), [false, false, true]);
  assert.equal(calls[2].expires, expires);
  sql("delete from sessions where id=?").run(b.sid);
  const changes = sql("select total_changes() as n");
  const before = changes.get().n;
  await advance(4000);
  assert.deepEqual(calls.slice(3).map((x) => x.empty), [true, false, false]);
  assert.deepEqual(b.frames, [9000, 13000, 0]);
  assert.deepEqual(a.frames, [9000, 9000, 13000, 13000, 17000, 17000]);
  assert.equal(changes.get().n, before);
  sql("update config set v=unixepoch() where k='gc'").run();
  await advance(12000);
  assert.equal(a.frames.length, 6);
  assert.equal(calls.length, 7);
});

test("v2 generation windows separate execution owners, DB scopes and routing policies", async (t) => {
  const { a, DB, watch, calls, advance } = generationProbes(t);
  watch(a);
  a.env.runTag = {};
  watch(a);
  a.env.DB = { prepare: DB.prepare };
  watch(a);
  a.env.headroom = { read: () => ({ goal: 2 }) };
  watch(a);
  await advance(8300);
  assert.deepEqual(calls.map((x) => x.empty), [
    false, false, false, false, true, true, true, true,
  ]);
  assert.equal(a.frames.length, 8);
});

test("v2 stalled generation queries cannot hold the next window or issue a late hint", async (t) => {
  const { a, sql, watch, calls, advance, gate } = generationProbes(t);
  const stalled = Promise.withResolvers();
  gate.wait = stalled.promise;
  const jobs = [];
  a.env.defer = (job) => jobs.push(job);
  watch(a);
  watch(a);
  await advance(2);
  watch(a);
  await advance(3998);
  await advance(2);
  await advance(3998);
  await advance(1);
  assert.equal(calls.filter((x) => x.empty).length, 1);
  delete gate.wait;
  sql("delete from sessions where id=?").run(a.sid);
  await advance(1100);
  assert.deepEqual(calls.map((x) => x.empty), [false, false, false, true, true, false]);
  assert.deepEqual(a.frames, [9000, 9000, 9000, 0]);
  await Promise.all(jobs.slice(0, 2));
  stalled.resolve();
  await advance(15000);
  assert.deepEqual(a.frames, [9000, 9000, 9000, 0]);
});

test("v2 direct generation check has no collection delay for one execution-owned cohort", async (t) => {
  const { a, watch, calls, advance } = generationProbes(t);
  watch(a);
  await advance(8000);
  assert.deepEqual(calls.map(x => x.empty), [false, true]);
  assert.deepEqual(a.frames, [9000, 13000]);
});

test("v2 simultaneous checks split at 32 sealed cohorts and never share member joins", async (t) => {
  const { a, watch, calls, advance } = generationProbes(t);
  for (let i = 0; i < 65; i++) watch(a);
  await advance(8100);
  assert.equal(calls.filter(x => !x.empty).length, 65);
  assert.equal(calls.filter(x => x.empty).length, 3);
  assert.equal(a.frames.filter(x => x === 9000).length, 65);
  assert.equal(a.frames.filter(x => x === 13000).length, 65);
});
