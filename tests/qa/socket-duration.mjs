// node --test tests/qa/socket-duration.mjs
// Advance Node and SQLite clocks together. Use the real socket/API handlers
// and a local WebSocketPair adapter. No TCP, wall-clock soak or real passkeys.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { setImmediate as turn } from "node:timers/promises";
import { api } from "../../nexus/api.mjs";
import { socket, localHints } from "../../nexus/socket.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const day = 86400,
  origin = "https://example.test";
const start = Date.UTC(2026, 11, 31, 12);
async function fixture(
  t,
  { hub = false, simple = false, paused = false } = {},
) {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const DB = migrateSQLite(database(null, checkpoint)),
    { raw } = DB;
  t.after(() => raw.close());
  const now = () => Math.floor(Date.now() / 1000);
  raw.function("unixepoch", now);
  const sql = (s) => raw.prepare(s);
  const add = (mode = "ask") => {
    const u = uuid();
    sql(
      "insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,?,unixepoch())",
    ).run(u, mode);
    return u;
  };
  const user = add(),
    token = uuid(),
    sid = createHash("sha256").update(token).digest("hex");
  sql("insert into sessions values(?,?,?)").run(sid, user, now() + 30 * day);
  sql("insert or replace into secrets values('alias',?)").run(uuid());
  const headers = {
    Origin: origin,
    cookie: "__Host-ne3xs=" + token,
    "X-NE3XS-Client": "1",
  };

  const frames = [],
    listeners = {},
    closes = [];
  const Base = Response,
    Pair = globalThis.WebSocketPair;
  t.after(() => {
    globalThis.Response = Base;
    if (Pair === undefined) delete globalThis.WebSocketPair;
    else globalThis.WebSocketPair = Pair;
  });
  globalThis.Response = class extends Base {
    constructor(body, opts) {
      if (opts?.status === 101) return opts;
      super(body, opts);
    }
  };
  globalThis.WebSocketPair = class {
    client = {};
    server = {
      accept() {},
      send(frame) {
        frames.push(JSON.parse(frame));
      },
      close(code, reason) {
        closes.push([code, reason]);
        listeners.close?.();
      },
      addEventListener(name, fn) {
        listeners[name] = fn;
      },
    };
  };
  const feed = localHints(DB);
  let notify;
  const binding = hub
    ? {
        hub: {
          online: new Set([user]),
          watch(u, wake) {
            assert.equal(u, user);
            notify = wake;
            return () => {
              notify = undefined;
            };
          },
        },
      }
    : { notices: feed };
  const open = () =>
    socket(
      new Request(origin + "/api/live?q=1" + (simple ? "&ui=simple" : ""), {
        headers: { ...headers, Upgrade: "websocket" },
      }),
      {
        DB,
        batchUpgrade: true,
        FF_EMP_MUTATIONS_PAUSED: String(paused),
        ...binding,
      },
    );
  assert.equal((await open()).status, 101);
  const send = (...args) => listeners.message({ data: JSON.stringify(args) });
  let seq = 0,
    version = 0;
  const frame = async (...args) => {
    frames.length = 0;
    await send(++seq, ...args);
    const reply = frames.find(([n]) => n === seq);
    assert(
      reply,
      "missing frame " +
        seq +
        " after " +
        (Date.now() - start) +
        " ms, close " +
        JSON.stringify(closes),
    );
    const [, status, body] = reply;
    if (body?.v) version = body.v;
    return { status, body };
  };
  const read = () => frame(0, version);
  const command = (route, body, key = uuid()) =>
    frame(route, JSON.stringify(body), key, 1);
  const logout = () =>
    api(
      new Request(origin + "/api/logout", {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
          "Idempotency-Key": uuid(),
        },
        body: "{}",
      }),
      { DB },
    );
  const tick = (seconds) => t.mock.timers.setTime(start + seconds * 1000);
  const pressure = () =>
    sql("insert or replace into request_meter values(?,425001)").run(
      new Date().toISOString().slice(0, 7),
    );
  return {
    DB,
    headers,
    user,
    sid,
    sql,
    add,
    read,
    logout,
    tick,
    open,
    command,
    send,
    frames,
    closes,
    feed,
    pressure,
    push: (id) => notify(id),
  };
}

const step = Number(process.env.SOCKET_STEP_SECONDS ?? 30);
assert([5, 30].includes(step));
test(
  "one metered connection handles a day of " +
    step +
    "s ticks over a UTC month boundary",
  async (t) => {
    const { user, sql, read, logout, tick, closes, feed } = await fixture(t);
    for (let s = 0; s <= day + 30; s += step) {
      tick(s);
      const { status, body } = await read();
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(feed.subscribers, 1);
      if (!s) assert.equal(body.full.mode, "ask");
    }
    assert.deepEqual(closes, []);
    assert.equal(sql("select sum(hits) n from request_meter").get().n, 1);
    assert.equal(
      sql("select expires from sessions where u=?").get(user).expires,
      start / 1000 + 30 * day,
    );
    assert.equal((await logout()).status, 200);
    assert.equal((await read()).status, 401);
    assert.deepEqual(closes, [[1000, "pause"]]);
    assert.equal(feed.subscribers, 0);
  },
);

for (const revoked of ["expired", "disabled", "different account"])
  test("an old socket rejects a session that is " + revoked, async (t) => {
    const { read, tick, sql, add, user, sid, closes } = await fixture(t);
    await read();
    tick(day);
    if (revoked === "expired")
      sql("update sessions set expires=unixepoch() where id=?").run(sid);
    if (revoked === "disabled")
      sql("update users set active=0 where id=?").run(user);
    if (revoked === "different account")
      sql("update sessions set u=? where id=?").run(add(), sid);
    assert.equal((await read()).status, 401);
    assert.deepEqual(closes, [[1000, "pause"]]);
  });

for (const writing of [false, true])
  test(
    "existing " +
      (writing ? "write" : "read") +
      " after a day observes the budget pause",
    async (t) => {
      const { read, command, tick, open, sql, pressure, closes } =
        await fixture(t);
      await read();
      tick(day);
      pressure();
      if (writing) {
        const reply = await command("prompt", {
          body: "ひとこと",
          lang: "ja",
          tag: "",
          kind: "adaptive",
          n: 3,
          priority: 0,
          bounty: 0,
          days: 1,
          fee: 0,
          context: [],
        });
        assert.equal(reply.status, 429);
        assert.equal(reply.body.error, "BUDGET_PAUSE");
      } else {
        const reply = await read();
        assert.equal(reply.status, 200);
        assert.equal(reply.body.m.pressure, 3);
      }
      assert.deepEqual(closes, [[1000, "pause"]]);
      assert.equal(sql("select count(*) n from prompts").get().n, 0);
      assert.equal(sql("select count(*) n from movements").get().n, 0);
      assert.equal((await open()).status, 403);
    },
  );

test("hub pushes require recent activity, retain bounded tickets and reauthorize retries", async (t) => {
  const { read, tick, sql, add, user, push, send, logout, frames } =
    await fixture(t, { hub: true });
  await read();
  tick(day);
  const p = uuid(),
    r = uuid(),
    v = add("answer");
  sql(
    "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)",
  ).run(p, user);
  sql("insert into assignments values(?,?,'alias',unixepoch(),0)").run(p, v);
  sql("insert into responses values(?,?,?,'hello',unixepoch(),null,0)").run(
    r,
    p,
    v,
  );
  push(r);
  await turn();
  assert.deepEqual(frames.at(-1), ["dirty"]);
  assert.equal((await read()).status, 200);
  for (let i = 0; i < 301; i++) push(r);
  await turn();
  const answers = frames
    .filter((row) => row[0] === "answer")
    .map((row) => row[1]);
  assert.equal(answers.length, 301);
  const oldest = answers[0],
    latest = answers.at(-1);
  await send("gap", oldest.ticket, oldest.n);
  assert.deepEqual(frames.at(-1), ["dirty"]);
  await send("gap", latest.ticket, latest.n);
  await turn();
  assert.equal(frames.at(-1)[1].id, r);
  assert.equal((await logout()).status, 200);
  await send("gap", latest.ticket, latest.n);
  await turn();
  assert.deepEqual(frames.at(-1), ["dirty"]);
});

test("hub rechecks a due budget before sending a body", async (t) => {
  const { read, tick, push, frames, pressure, closes } = await fixture(t, {
    hub: true,
  });
  await read();
  tick(60);
  pressure();
  frames.length = 0;
  push(uuid());
  await turn();
  assert.deepEqual(frames, []);
  assert.deepEqual(closes, [[1000, "pause"]]);
});

test("a day-old socket still respects the current per-minute limit", async (t) => {
  const { read, tick, closes, sql, user } = await fixture(t);
  await read();
  tick(day);
  const key = user + ":r" + Math.floor(Date.now() / 60000);
  sql("insert into limits values(?,90,unixepoch()+120)").run(key);
  assert.equal((await read()).status, 429);
  assert.deepEqual(closes, [[1000, "pause"]]);
});

for (const simple of [true, false]) {
  test(
    "legacy paused account on first WebSocket sync, simple UI " + simple,
    async (t) => {
      const { sql, read, user } = await fixture(t, { simple });
      sql("update users set mode='idle' where id=?").run(user);
      const { status, body } = await read();
      assert.equal(status, 200);
      const mode = simple ? "ask" : "idle";
      assert.equal(body.full.mode, mode);
      assert.equal(
        sql("select mode from users where id=?").get(user).mode,
        mode,
      );
    },
  );
}

function answers({ sql, user, add }, owner = user) {
  const p = uuid();
  sql(
    "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)",
  ).run(p, owner);
  sql("insert into limits values(?,3,unixepoch()+3600)").run("award:" + p);
  return Array.from({ length: 4 }, () => {
    const r = uuid(),
      v = add("answer");
    sql("insert into assignments values(?,?,?,unixepoch(),0)").run(
      p,
      v,
      uuid(),
    );
    sql("insert into responses values(?,?,?,'answer',unixepoch(),null,0)").run(
      r,
      p,
      v,
    );
    return r;
  });
}

test("day-old socket and an HTTP retry share one receipt, reward caps and write quota", async (t) => {
  const f = await fixture(t);
  const { DB, headers, tick, sql, command } = f;
  tick(day);
  const [r, ...also] = answers(f),
    key = uuid();
  const receipt = { r, also };
  assert.equal((await command("viewed", receipt, key)).status, 200);
  assert.equal(sql("select sum(hits) n from request_meter").get().n, 1);
  const res = await api(
    new Request(origin + "/api/viewed", {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(receipt),
    }),
    { DB, meterInBatch: true },
  );
  assert.equal(res.status, 200);
  assert.equal(sql("select sum(hits) n from request_meter").get().n, 2);
  assert.equal(
    sql("select sum(n) n from limits where k like '%:w%'").get().n,
    8,
  );
  assert.equal((await command("viewed", { r }, key)).status, 409);
  assert.equal((await command("viewed", { r })).status, 200);
  assert.equal(
    sql("select count(*) n from movements where kind='view_reward'").get().n,
    3,
  );
  assert.equal(
    sql(
      "select count(distinct dst) n from movements where amount=1000000",
    ).get().n,
    3,
  );
  assert.equal(
    sql("select sum(delta_micro_emp) n from ledger_entries").get().n,
    0,
  );
});

test("socket view receipts reject unrelated accounts, malformed batches and revoked sessions", async (t) => {
  const f = await fixture(t);
  const { command, add, logout, sql } = f;
  const [r] = answers(f),
    [foreign] = answers(f, add());
  assert.equal((await command("viewed", { r: foreign })).status, 404);
  assert.equal((await command("viewed", { r, also: [foreign] })).status, 403);
  assert.equal((await command("viewed", { r, also: [r] })).status, 400);
  assert.equal((await logout()).status, 200);
  assert.equal((await command("viewed", { r })).status, 401);
  assert.equal(sql("select count(*) n from movements").get().n, 0);
});

test("EMP pause and quota still reject socket receipts before a reward", async (t) => {
  const f = await fixture(t, { paused: true });
  const { user, command, sql } = f;
  const [r] = answers(f);
  assert.equal(
    (await command("viewed", { r })).body.error,
    "EMP_MUTATIONS_PAUSED",
  );
  sql("update limits set n=60 where k=?").run(
    user + ":w" + Math.floor(Date.now() / 60000),
  );
  assert.equal((await command("viewed", { r })).status, 429);
  assert.equal(sql("select count(*) n from movements").get().n, 0);
});

test("a second notification during a read survives preflight and coalesces until the next read", async (t) => {
  const { read, user, feed, frames, DB } = await fixture(t);
  await read();
  const wake = () => feed.notify(user);
  wake();
  await turn();
  assert.deepEqual(frames.at(-1), ["dirty", 1]);
  const original = DB.batch;
  let fired = false;
  DB.batch = async (queries) => {
    const rows = original(queries);
    if (!fired) {
      fired = true;
      wake();
      await turn();
    }
    return rows;
  };
  assert.equal((await read()).status, 200);
  assert(fired);
  const count = () => frames.filter(([key]) => key === "dirty").length;
  assert.equal(count(), 1);
  wake();
  await turn();
  assert.equal(count(), 1);
  assert.equal((await read()).status, 200);
  wake();
  await turn();
  assert.equal(count(), 1);
});

for (const revoked of [false, true]) {
  test("a local hint during the first read waits for authorization, revoked=" + revoked, async (t) => {
    const { read, user, feed, frames, DB, logout } = await fixture(t);
    if (revoked) assert.equal((await logout()).status, 200);
    const original = DB.batch;
    let fired = false;
    const count = () => frames.filter(([key]) => key === "dirty").length;
    DB.batch = async (queries) => {
      const rows = original(queries);
      if (!fired) {
        fired = true;
        feed.notify(user);
        feed.notify(user);
        await turn();
        assert.equal(count(), 0);
        assert.equal(feed.subscribers, 0);
      }
      return rows;
    };
    assert.equal((await read()).status, revoked ? 401 : 200);
    assert(fired);
    await turn();
    assert.equal(count(), revoked ? 0 : 1);
    assert.equal(feed.subscribers, revoked ? 0 : 1);
    if (!revoked) {
      assert.equal((await read()).status, 200);
      await turn();
      assert.equal(count(), 0);
    }
  });
}

test("overlapping first reads track only hints after each tab began, scoped to the same account and DB", () => {
  const feed = localHints({});
  const first = feed.openingRead("owner");
  localHints({}).notify("owner");
  feed.notify("other");
  assert.equal(first.changed, false);
  feed.assigned("owner");
  const next = feed.openingRead("owner");
  assert.equal(first.changed, true);
  assert.equal(next.changed, false);
  first.release();
  feed.notify("owner");
  assert.equal(next.changed, true);
  next.release();
  const last = feed.openingRead("owner");
  assert.equal(last.changed, false);
  last.release();
  assert.equal(feed.subscribers, 0);
});
