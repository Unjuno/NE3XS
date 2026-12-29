// node --test tests/qa/socket-renew.mjs
// Exercise the authenticated socketFrame handler, without opening a network port.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { api } from "../../nexus/api.mjs";
import { localHints } from "../../nexus/socket.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const digest = (token) => createHash("sha256").update(token).digest("hex");
function setup(t) {
  const DB = migrateSQLite(database(null, checkpoint)),
    { raw } = DB;
  t.after(() => raw.close());
  const now = Math.floor(Date.now() / 1000);
  t.mock.method(Date, "now", () => now * 1000);
  t.mock.method(Math, "random", () => 0.5);
  raw.function("unixepoch", () => now);
  const sql = (s) => raw.prepare(s);
  sql("insert or replace into secrets values('alias',?)").run(uuid());
  sql("insert or replace into config values('gc',?)").run(now + 600);
  const feed = localHints(DB);
  const updates = [],
    admissions = [];
  const hooks = {};
  const prepare = DB.prepare;
  DB.prepare = (text) => {
    const stmt = prepare(text);
    if (
      /update users (?:not indexed )?set seen\s*=/i.test(text) ||
      /^insert into limits select s\.u/i.test(text)
    ) {
      const shared = /json_each\(/i.test(text);
      const renewal = /update users /i.test(text);
      // The ordinary routing pulse also batches updates and returns IDs.
      // The admission shortcut has the extra no-pending-first guard.
      const shortcut = shared && /from waiting_first/i.test(text);
      for (const method of ["first", "run", "all"]) {
        const execute = stmt[method];
        stmt[method] = (...args) => {
          if (renewal && shared) hooks.beforeRenewal?.();
          const result = execute(...args);
          if (renewal) {
            updates.push({
              shared,
              shortcut,
              ids: result?.results?.map((x) => x.id) ?? [],
            });
            if (shared && hooks.lost) return { results: [] };
          } else admissions.push(result.results.length);
          return result;
        };
      }
    }
    return stmt;
  };
  function actor(age = 12, mode = "answer") {
    const id = uuid(),
      token = uuid();
    sql(
      "insert into users(id,created,age,mode,seen,tags) values(?,?,1,?,?,?)",
    ).run(id, now - 200000, mode, now - age, id.slice(0, 8));
    sql("insert into sessions values(?,?,?)").run(digest(token), id, now + 600);
    return { id, token, stream: {} };
  }
  const sync = async ({ id, token, stream, onSample, headroom }) => {
    const result = await api(
      {
        method: "GET",
        url: "https://example.test/api/sync/events?cursor=0",
        headers: new Headers({
          cookie: "__Host-ne3xs=" + token,
          "X-NE3XS-Client": "1",
        }),
      },
      {
        DB,
        feed,
        socketActor: id,
        socketFrame: true,
        stream,
        onSample,
        headroom,
      },
    );
    return { status: result.status, ...(await result.json()) };
  };
  const key = ({ id }) => id + ":r" + Math.floor(now / 60);
  const quota = (a) =>
    sql("select n from limits where k=?").get(key(a))?.n ?? 0;
  const seen = ({ id }) =>
    sql("select seen from users where id=?").get(id).seen;
  const run = (accounts) => Promise.all(accounts.map(sync));
  return {
    DB,
    sql,
    actor,
    run,
    sync,
    key,
    quota,
    seen,
    now,
    updates,
    admissions,
    hooks,
  };
}

test("idle socket frames share one presence update, with one quota unit per frame", async (t) => {
  const { actor, run, seen, quota, sql, now, updates, admissions } = setup(t);
  const actors = [10, 11, 12, 15, 30, 35, 41, 44].map((age) => actor(age)),
    fresh = actor(9);
  const all = [...actors, fresh];
  const rows = await run(all);
  for (const [i, a] of all.entries()) {
    assert.equal(rows[i].status, 200);
    assert.equal(rows[i].tags, a.id.slice(0, 8));
    assert.deepEqual(rows[i].prompts, []);
    assert.equal(seen(a), a === fresh ? now - 9 : now);
    assert.equal(quota(a), 1);
  }
  assert.deepEqual(admissions, [all.length]);
  assert.equal(
    updates.length,
    1,
    "expected one SQL statement for all due sockets",
  );
  assert.equal(updates[0].shared, true);
  assert.deepEqual(updates[0].ids.sort(), actors.map((a) => a.id).sort());
  const repeated = await run(all);
  assert(repeated.every((row) => row.status === 200 && row.unchanged));
  assert.equal(updates.length, 1);
  for (const a of all) assert.equal(quota(a), 2);
  assert.equal(sql("select count(*) n from request_meter").get().n, 0);
});

test("revoked, expired, disabled, over-quota and mismatched actors never renew", async (t) => {
  const { actor, run, seen, quota, key, sql, now } = setup(t);
  const [revoked, expired, disabled, full, wrong, a, b] = Array.from(
    { length: 7 },
    () => actor(),
  );
  sql("delete from sessions where id=?").run(digest(revoked.token));
  sql("update sessions set expires=? where id=?").run(
    now,
    digest(expired.token),
  );
  sql("update users set active=0 where id=?").run(disabled.id);
  sql("insert into limits values(?,90,?)").run(key(full), now + 120);
  const rows = await run([
    revoked,
    expired,
    disabled,
    full,
    { ...wrong, id: uuid() },
    a,
    b,
  ]);
  assert.deepEqual(
    rows.map((x) => x.status),
    [401, 401, 401, 429, 401, 200, 200],
  );
  for (const rejected of [revoked, expired, disabled, full, wrong])
    assert.equal(seen(rejected), now - 12);
  assert.equal(quota(revoked), 0);
  assert.equal(quota(expired), 0);
  assert.equal(quota(full), 90);
  for (const accepted of [a, b]) {
    assert.equal(seen(accepted), now);
    assert.equal(quota(accepted), 1);
  }
});

test("a missing shared renewal acknowledgement falls back without duplicating quota", async (t) => {
  const { actor, run, seen, quota, now, updates, hooks } = setup(t);
  const actors = Array.from({ length: 4 }, () => actor());
  hooks.lost = true;
  const rows = await run(actors);
  assert(rows.every((r) => r.status === 200));
  assert(updates.some((u) => u.shared && u.ids.length === actors.length));
  for (const a of actors) {
    assert.equal(seen(a), now);
    assert.equal(quota(a), 1);
  }
});

test("a mode reset between admission and group renewal is not undone", async (t) => {
  const { actor, run, sync, seen, quota, sql, now, updates, hooks } = setup(t);
  const [reset, ...others] = Array.from({ length: 4 }, () => actor());
  hooks.beforeRenewal = () => {
    delete hooks.beforeRenewal;
    sql("update users set mode='ask',seen=0 where id=?").run(reset.id);
  };
  const rows = await run([reset, ...others]);
  assert(rows.every((r) => r.status === 200));
  assert(updates.some((u) => u.shared));
  assert.equal(seen(reset), 0);
  for (const a of others) assert.equal(seen(a), now);
  assert.equal(quota(reset), 1);
  const next = await sync(reset);
  assert.equal(next.status, 200);
  assert.equal(next.mode, "ask");
  assert.equal(quota(reset), 2);
});

test("a pending question still reaches an eligible answerer on a due pulse", async (t) => {
  const { actor, run, sql, now, quota } = setup(t);
  const owner = actor(0, "ask"),
    p = uuid(),
    actors = Array.from({ length: 4 }, () => actor());
  sql(
    "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,?,?,0)",
  ).run(p, owner.id, now - 10, now + 600);
  assert(sql("select 1 from waiting_first where pending=?").get(p));
  const rows = await run(actors);
  assert(rows.every((r) => r.status === 200));
  const recipients = sql("select u from assignments where p=? and skip=0").all(
    p,
  );
  assert(recipients.length > 0);
  const follow = await run(actors);
  for (const [i, a] of actors.entries()) {
    assert.equal(quota(a), 2);
    const latest = follow[i].unchanged ? rows[i] : follow[i];
    assert.equal(
      latest.prompts.some((x) => x.id === p),
      recipients.some((x) => x.u === a.id),
    );
  }
});

test("sampled frames observe the latest budget and leave monthly hits unchanged", async (t) => {
  const { actor, run, sql, seen, now, quota } = setup(t);
  const ordinary = [actor(), actor()];
  const sampled = [actor(), actor()];
  const observations = sampled.map((a) => {
    const levels = [];
    a.onSample = (level, time) => {
      assert(Number.isSafeInteger(time));
      levels.push(level);
    };
    return levels;
  });
  const month = new Date().toISOString().slice(0, 7);
  sql("insert into request_meter values(?,425001)").run(month);
  const rows = await run([...ordinary, ...sampled]);
  assert.deepEqual(
    rows.map((r) => r.status),
    [200, 200, 200, 200],
  );
  assert.deepEqual(
    rows.map((r) => r.pressure),
    [0, 0, 3, 3],
  );
  assert.deepEqual(observations, [[3], [3]]);
  for (const a of [...ordinary, ...sampled]) {
    assert.equal(seen(a), now);
    assert.equal(quota(a), 1);
  }
  assert.equal(sql("select sum(hits) n from request_meter").get().n, 425001);
});

test("work arriving between admission and renewal bypasses the idle shortcut", async (t) => {
  const { actor, run, sql, now, quota, hooks } = setup(t);
  const owner = actor(0, "ask"),
    p = uuid(),
    actors = Array.from({ length: 4 }, () => actor(60));
  hooks.beforeRenewal = () => {
    delete hooks.beforeRenewal;
    sql(
      "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,?,?,0)",
    ).run(p, owner.id, now - 10, now + 600);
  };
  const rows = await run(actors);
  assert(rows.every((r) => r.status === 200));
  assert(sql("select 1 from prompts where id=?").get(p));
  assert(
    sql("select 1 from assignments where p=? and skip=0").get(p),
    "freshly queued question must trigger dispatch",
  );
  for (const a of actors) assert.equal(quota(a), 1);
});

test("due budget sampling shares the idle read while reporting to every socket", async (t) => {
  const { actor, run, seen, now, quota, updates, admissions } = setup(t);
  const sockets = Array.from({ length: 6 }, () => {
    const samples = [];
    return { ...actor(65), samples, onSample: (level) => samples.push(level) };
  });
  const rows = await run(sockets);
  assert(rows.every((r) => r.status === 200 && r.pressure === 0));
  assert.deepEqual(admissions, [sockets.length]);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].shared, true);
  for (const a of sockets) {
    assert.deepEqual(a.samples, [0]);
    assert.equal(quota(a), 1);
    assert.equal(seen(a), now);
  }
});

function headroom(goal) {
  return { enter() {}, leave() {}, read: () => ({ fan: 3, wave: 12, goal }) };
}

for (const goal of [1, 5])
  test(
    "covered threads respect the current invitation goal " + goal,
    async (t) => {
      const { actor, run, sql, now, updates, seen } = setup(t);
      const owner = actor(0, "ask"),
        respondent = actor(0),
        p = uuid();
      const waiting = Array.from({ length: 6 }, () => ({
        ...actor(22),
        headroom: headroom(goal),
      }));
      sql(
        "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,?,?,0)",
      ).run(p, owner.id, now - 15, now + 600);
      sql("insert into assignments values(?,?,'first',?,0)").run(
        p,
        respondent.id,
        now - 3,
      );
      sql("insert into responses values(?,?,?,'ok',?,null,0)").run(
        uuid(),
        p,
        respondent.id,
        now - 2,
      );
      const rows = await run(waiting);
      assert(rows.every((r) => r.status === 200));
      for (const a of waiting) assert.equal(seen(a), now);
      assert.equal(
        updates.some((u) => u.shortcut && u.ids.length === waiting.length),
        goal === 1,
      );
      const recipients = sql(
        "select u from assignments where p=? and skip=0 and u<>?",
      ).all(p, respondent.id);
      assert.equal(recipients.length > 0, goal > 1);
      // A response goal is not a hard cap on concurrent invitations.
      assert.equal(new Set(recipients.map((r) => r.u)).size, recipients.length);
      for (const [i, a] of waiting.entries()) {
        assert.equal(
          rows[i].prompts.some((x) => x.id === p),
          recipients.some((x) => x.u === a.id),
        );
      }
      if (goal === 1) assert(rows.every((r) => !r.prompts.length));
    },
  );

for (const state of ["fresh", "pending", "expired", "old", "reset"])
  test("delivery pulse separates renewal from routing: " + state, async (t) => {
    const { actor, sync, sql, now, seen, quota } = setup(t);
    const owner = actor(0, "ask"),
      a = actor(0),
      p = uuid(),
      extra = uuid();
    for (let i = 0; i < 4; i++) actor(0);
    const first = await sync(a);
    assert.deepEqual(first.prompts, []);
    sql("update users set seen=? where id=?").run(
      state === "reset" ? 0 : now - (state === "expired" ? 46 : 12),
      a.id,
    );
    const root = sql(
      "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,?,?,0)",
    );
    root.run(p, owner.id, now - (state === "old" ? 20 : 1), now + 600);
    sql("insert into assignments values(?,?,'first',?,0)").run(p, a.id, now);
    if (state === "pending") root.run(extra, owner.id, now - 2, now + 600);
    const result = await sync(a);
    assert.equal(result.status, 200);
    assert(result.prompts.some((row) => row.id === p));
    assert.equal(seen(a), now);
    assert.equal(quota(a), 2);
    const delivered = sql(
      "select count(*) n from assignments where p=? and skip=0",
    );
    if (state === "pending") assert(delivered.get(extra).n > 0);
    else if (state === "fresh") assert.equal(delivered.get(p).n, 1);
    else assert(delivered.get(p).n > 1);
  });

// Best-case estimate only: the SQLite adapter reports no D1 storage bytes.
// Seed the monthly meter near the boundary instead of making 425k upgrades.
test("a batch crossing the monthly stop cannot authorize the remaining reconnects", async (t) => {
  const { DB, actor, sql, quota } = setup(t);
  const month = new Date().toISOString().slice(0, 7);
  const people = Array.from({ length: 64 }, () => actor(0));
  sql("insert into request_meter values(?,424968)").run(month);
  const results = await Promise.all(
    people.map(async (a) => {
      let authenticated;
      const res = await api(
        new Request("https://example.test/api/live/check", {
          headers: { cookie: "__Host-ne3xs=" + a.token, "X-NE3XS-Client": "1" },
        }),
        {
          DB,
          meterInBatch: true,
          onActor: (u) => {
            authenticated = u;
          },
        },
      );
      assert.equal(authenticated, res.status === 200 ? a.id : undefined);
      assert.equal(quota(a), 0);
      return res.status;
    }),
  );
  assert.equal(results.filter((x) => x === 200).length, 32);
  assert.equal(results.filter((x) => x === 403).length, 32);
  assert.equal(
    sql("select hits from request_meter where month=?").get(month).hits,
    425032,
  );
});
