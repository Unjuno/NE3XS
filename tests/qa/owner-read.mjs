// Local D1. Both branches use the same session, CSPRNG IDs, database, actor
// quota and saved socket checkpoint. Timings do not include human think time.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cpus } from "node:os";
import test from "node:test";
import { api } from "../../nexus/api.mjs";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

async function setup(t) {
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
    q(
      "insert into movements values(?,'mint',?,3000000,'fixture',null,null,unixepoch(),null)",
      randomUUID(),
      owner,
    ),
    q("insert or replace into config values('gc',unixepoch()+600)"),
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
        "&wait=" +
        waitFor,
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
  // Each new UTC minute inserts a key and one expiry-index row. All
  // subsequent reads in that minute write only the counter.
  const { reads, buckets } = await q(
    "select sum(n) reads,count(*) buckets from limits where k like ?",
    owner + ":r%",
  ).first();
  assert.equal(reads, 1 + 2 * n);
  assert.equal(
    [...ordinary, ...direct].reduce((sum, x) => sum + x.written, 0),
    2 * n + buckets - 1,
  );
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
      cpu: cpus()[0].model,
      mhz: cpus()[0].speed || null,
      n,
      ordinary: distribution(ordinary),
      notified: distribution(direct),
    }),
  );
});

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
  const { owner, q, recipients, answer, stream, sync } = await setup(t);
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
