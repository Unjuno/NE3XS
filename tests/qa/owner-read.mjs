// Local D1. Both branches use the same session, CSPRNG IDs, database, actor
// quota and saved socket checkpoint. Timings do not include human think time.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cpus } from "node:os";
import test from "node:test";
import { api } from "../../nexus/api.mjs";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

async function setup(t, beforePost = false, fixedPulse = true) {
  const { db, mf } = await fixture(checkpoint);
  t.after(() => mf.dispose());
  await migrateD1(db);
  const owner = randomUUID(),
    p = randomUUID();
  const token = randomUUID(),
    session = createHash("sha256").update(token).digest("hex");
  const recipients = Array.from({ length: 5 }, () => randomUUID());
  const q = (s, ...args) =>
    args.length ? db.prepare(s).bind(...args) : db.prepare(s);
  await db.batch([
    ...[owner, ...recipients].map((u) =>
      q(
        "insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,?,unixepoch())",
        u,
        u === owner ? "ask" : "answer",
      ),
    ),
    q("insert into sessions values(?,?,unixepoch()+600)", session, owner),
    q("insert into keys values(?,?,'key',0)", randomUUID(), owner),
    q("insert or replace into config values('gc',unixepoch()+600)"),
  ]);
  // Replay both reads at the same age of the persisted presence pulse.
  // A slow runner otherwise crosses the five-second routing heartbeat while
  // replaying a single checkpoint. Keep performance.now(), D1 and timers live.
  // The quota test uses SQLite's current minute and runs on wall time.
  if (fixedPulse) {
    const { seen } = await q("select seen from users where id=?", owner).first();
    t.mock.timers.enable({ apis: ["Date"], now: seen * 1000 });
  }
  const initial = beforePost ? await sync({}, false, 200, owner, null) : null;
  await db.batch([
    q(
      "insert into prompts values(?,?,'hello','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)",
      p,
      owner,
    ),
    ...recipients.map((u, i) =>
      q(
        "insert into assignments values(?,?,?,unixepoch(),0)",
        p,
        u,
        "alias-" + i,
      ),
    ),
    q("insert into user_events(u,p,at) values(?,?,unixepoch())", owner, p),
    q(
      "insert into post_media values(?,?,?,?,'i',null,unixepoch()+600)",
      randomUUID(),
      owner,
      p,
      p,
    ),
    ...(beforePost ? [] : [q(
      "insert into movements values(?,'mint',?,3000000,'fixture',null,null,unixepoch(),null)",
      randomUUID(),
      owner,
    )]),
  ]);
  const answer = async (i, live = true) => {
    const r = randomUUID(),
      u = recipients[i];
    await db.batch([
      q(
        "insert into responses values(?,?,?,?,unixepoch(),null,0)",
        r,
        p,
        u,
        'answer "日本語" ' + i,
      ),
      q("insert into user_events(u,p,at) values(?,?,unixepoch())", owner, p),
      q(
        "insert into post_media values(?,?,?,?,'ai',null,unixepoch()+?)",
        randomUUID(),
        u,
        r,
        p,
        live ? 600 : -1,
      ),
    ]);
    return r;
  };
  async function sync(
    original,
    notified,
    status = 200,
    actor = owner,
    waitFor = p,
  ) {
    const stream = structuredClone(original);
    let calls = 0,
      read = 0,
      written = 0;
    const record = ({ meta }) => {
      read += meta.rows_read;
      written += meta.rows_written;
    };
    // Collect metadata for first() too, which usually drops D1 row counts.
    const raw = new WeakMap();
    function wrap(stmt) {
      const wrapper = {
        bind: (...args) => wrap(stmt.bind(...args)),
        async all() {
          calls++;
          const result = await stmt.all();
          record(result);
          return result;
        },
        async run() {
          calls++;
          const result = await stmt.run();
          record(result);
          return result;
        },
        async first() {
          return (await wrapper.all()).results[0];
        },
      };
      raw.set(wrapper, stmt);
      return wrapper;
    }
    const DB = {
      prepare: (sql) => wrap(db.prepare(sql)),
      async batch(list) {
        calls++;
        const rows = await db.batch(list.map((item) => raw.get(item)));
        rows.forEach(record);
        return rows;
      },
    };
    const request = new Request(
      "https://example.org/api/sync/events?cursor=" +
        (original.cursor ?? 0) +
        (waitFor ? "&wait=" + waitFor : ""),
      {
        headers: {
          cookie: "__Host-ne3xs=" + token,
          "X-NE3XS-Client": "1",
        },
      },
    );
    const start = performance.now();
    const res = await api(request, {
      DB,
      stream,
      notified,
      socketActor: actor,
      socketFrame: true,
      feed: { localHint: true },
    });
    const data = await res.json();
    const elapsed = performance.now() - start;
    assert.equal(res.status, status, JSON.stringify(data));
    delete data.serverTime;
    return { data, stream, calls, read, written, elapsed };
  }
  if (beforePost)
    return { owner, p, db, q, recipients, answer, stream: initial.stream, sync };
  const { stream, data } = await sync({}, false);
  assert.equal(data.prompts[0].delivered, 1);
  assert.equal(data.prompts[0].covered, 0);
  assert.deepEqual(data.replies, []);
  assert.equal(data.balance, 3000000);
  return { owner, p, db, q, recipients, answer, stream, sync };
}

test("a notified owner receives the identical first reply, media and cursor in one authenticated D1 call", async (t) => {
  const { owner, recipients, answer, stream, sync, q } = await setup(t);
  const first = await answer(0);
  const direct = [],
    ordinary = [];
  const n = 24;
  for (let i = 0; i < n; i++) {
    const a = await sync(stream, !!(i % 2)),
      b = await sync(stream, !(i % 2));
    const [fast, slow] = i % 2 ? [a, b] : [b, a];
    assert.equal(fast.calls, 1);
    assert.equal(slow.calls, 2);

    assert.deepEqual(fast.data, slow.data);
    assert.equal(fast.data.replies[0].id, first);
    assert.equal(fast.data.replies[0].media, "ai");
    assert.equal(fast.data.prompts[0].media, "i");
    assert.equal(fast.data.prompts[0].covered, 1);
    assert.equal(fast.data.events.length, 1);
    assert.equal(fast.data.keys.length, 1);
    for (const u of [owner, ...recipients])
      assert(!JSON.stringify(fast.data).includes(u));
    direct.push(fast);
    ordinary.push(slow);
  }
  // Migration 0048 removes the expiry index. Even a UTC minute
  // crossing must still charge exactly one counter write per read.
  const { reads } = await q(
    "select sum(n) reads from limits where k like ?",
    owner + ":r%",
  ).first();
  assert.equal(reads, 1 + 2 * n);
  assert.equal(
    [...ordinary, ...direct].reduce((sum, x) => sum + x.written, 0),
    2 * n,
  );
  reportTimes("retained", ordinary, direct);

  // This checkpoint has a nonzero cursor. At five seconds the normal
  // maintenance batch is due even though both cached views are still valid.
  assert.ok(stream.cursor > 0);
  t.mock.timers.tick(4000);
  const early = await sync(stream, true);
  assert.equal(early.calls, 1);
  assert.equal((await sync(stream, false)).calls, 2);
  t.mock.timers.tick(1000);
  assert.ok(stream.rows.until > Date.now() / 1000);
  assert.ok(stream.empView.until > Date.now() / 1000);
  const due = await sync(stream, true);
  assert.equal(due.calls, 3);
  assert.deepEqual(due.data, early.data);
  assert.equal((await sync(stream, false)).calls, 3);
});

function reportTimes(phase, ordinary, direct) {
  const n = direct.length;
  assert.equal(n, ordinary.length);
  const distribution = (list) =>
    Object.fromEntries(
      ["calls", "read", "written", "elapsed"].map((key) => {
        const sorted = list
          .map((m) => +m[key].toFixed(3))
          .sort((a, b) => a - b);
        return [
          key,
          {
            min: sorted[0],
            p50: sorted[n / 2 - 1],
            p95: sorted[Math.ceil(n * 0.95) - 1],
            max: sorted.at(-1),
          },
        ];
      }),
    );
  console.log(
    JSON.stringify({
      node: process.version,
      phase,
      cpu: cpus()[0].model,
      mhz: cpus()[0].speed || null,
      n,
      ordinary: distribution(ordinary),
      notified: distribution(direct),
    }),
  );
}

test("coalesced replies preserve order, expiry and every event, falling back above four", async (t) => {
  const { answer, stream, sync } = await setup(t);
  const ids = [];
  for (let i = 0; i < 5; i++) {
    ids.unshift(await answer(i, i !== 1));
    const fast = await sync(stream, true),
      ordinary = await sync(stream, false);
    assert.deepEqual(fast.data, ordinary.data);
    assert.deepEqual(
      fast.data.replies.map((r) => r.id),
      ids,
    );
    assert.equal(fast.data.events.length, ids.length);
    if (i > 0) assert.equal(fast.data.replies.at(-2).media, undefined);
    if (i < 4) assert.equal(fast.calls, 1);
    else assert(fast.calls > 1);
  }
});

test("journal gaps, erasure, changed wallet and other threads take ordinary reads", async (t) => {
  const { owner, q, answer, stream, sync } = await setup(t);
  await answer(0);
  const compare = async (s = stream) => {
    const fast = await sync(s, true),
      ordinary = await sync(s, false);
    assert.deepEqual(fast.data, ordinary.data);
    assert(fast.calls > 1);
    return fast.data;
  };
  await compare({
    ...stream,
    rows: { ...stream.rows, rev: stream.rows.rev - 1 },
  });
  await compare({ ...stream, rows: { ...stream.rows, until: 0 } });
  await compare({ ...stream, empView: { ...stream.empView, until: 0 } });
  await q(
    "insert into movements values(?,'mint',?,4000000,'fixture',null,null,unixepoch(),null)",
    randomUUID(),
    owner,
  ).run();
  const wallet = await compare();
  assert.equal(wallet.balance, 7000000);
  assert.equal(wallet.history.length, 2);
  await q(
    "insert into prompts values(?,?,'other','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)",
    randomUUID(),
    owner,
  ).run();
  const current = await compare();
  assert.equal(current.prompts.length, 2);
  await q("insert or replace into config values('erasure_epoch',10)").run();
  await compare();
});

test("a notified read still enforces blocks in both directions, actor binding, revocation and quota", async (t) => {
  const { owner, q, recipients, answer, stream, sync } = await setup(t, false, false);
  await answer(0);
  await answer(1);
  await sync(stream, true, 401, recipients[2]);
  await q(
    "insert into blocks values(?,?),(?,?)",
    owner,
    recipients[0],
    recipients[1],
    owner,
  ).run();
  const blocked = await sync(stream, true);
  assert.deepEqual(blocked.data.replies, []);
  assert.deepEqual(blocked.data, (await sync(stream, false)).data);
  assert(blocked.calls > 1);
  await q(
    "insert or replace into limits values(?||':r'||(unixepoch()/60),90,unixepoch()+120),(?||':r'||(unixepoch()/60+1),90,unixepoch()+180)",
    owner,
    owner,
  ).run();
  const limited = await sync(stream, true, 429);
  assert.equal(limited.data.limitReason, "read");
  assert.equal(limited.data.replies, undefined);
  await q("delete from sessions where u=?", owner).run();
  const revoked = await sync(stream, true, 401);
  assert.equal(revoked.data.replies, undefined);
});


test("first reply can beat the first waiting read on a formerly empty owner socket", async (t) => {
  const { owner, q, answer, stream, sync, p, recipients } = await setup(t, true);
  assert.equal(stream.waitFor, null);
  assert.equal(stream.rows.prompts.length, 0);
  assert.equal(stream.rows.replies.length, 0);
  const first = await answer(0);
  const ordinary = [], direct = [];
  for (let i = 0; i < 24; i++) {
    const a = await sync(stream, !!(i % 2));
    const b = await sync(stream, !(i % 2));
    const [quick, slow] = i % 2 ? [a, b] : [b, a];
    assert.deepEqual(quick.data, slow.data);
    assert.equal(quick.calls, 1);
    assert.equal(slow.calls, 2);
    assert.equal(quick.written, 1);
    assert.equal(slow.written, 1);
    ordinary.push(slow);
    direct.push(quick);
  }
  reportTimes("beforeFirstWait", ordinary, direct);
  const fast = direct[0];
  assert.equal(fast.data.replies[0].id, first);
  assert.equal(fast.data.prompts[0].id, p);
  assert.equal(fast.data.replies[0].media, "ai");
  assert.equal(fast.data.balance, 0);
  assert.equal((await sync(stream, true, 401, recipients[0])).data.replies, undefined);
  await q("insert into blocks values(?,?)", owner, recipients[0]).run();
  const blocked = await sync(stream, true);
  assert.deepEqual(blocked.data, (await sync(stream, false)).data);
  assert.deepEqual(blocked.data.replies, []);
  await q("delete from sessions where u=?", owner).run();
  assert.equal((await sync(stream, true, 401)).data.replies, undefined);
});

test("a new owner thread cannot mask a wallet change or another thread", async (t) => {
  const { owner, q, answer, stream, sync } = await setup(t, true);
  await answer(0);
  await q("insert into movements values(?,'mint',?,4000000,'fixture',null,null,unixepoch(),null)", randomUUID(), owner).run();
  const wallet = await sync(stream, true);
  assert.deepEqual(wallet.data, (await sync(stream, false)).data);
  assert.equal(wallet.data.balance, 4000000);
  assert(wallet.calls > 1);
  await q("insert into prompts values(?,?,'other','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)", randomUUID(), owner).run();
  const other = await sync(stream, true);
  assert.deepEqual(other.data, (await sync(stream, false)).data);
  assert.equal(other.data.prompts.length, 2);
  assert(other.calls > 1);
});
