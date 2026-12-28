// node --test tests/qa/sweep-epoch.mjs
// Use the actual migrations, sync handler and dispatch SQL. Interleave a
// second writer at a statement boundary without timing-dependent sleeps.
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
import test from "node:test";
import { api } from "../../nexus/api.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

function setup(t) {
  const DB = migrateSQLite(database(null, checkpoint));
  const { raw, prepare } = DB;
  t.after(() => raw.close());
  const now = Math.floor(Date.now() / 1000);
  t.mock.method(Date, "now", () => now * 1000);
  t.mock.method(Math, "random", () => 0.5); // Skip diagnostic sampling.
  raw.function("unixepoch", () => now);
  const [owner, caller, token] = [id(), id(), id()];
  const peers = Array.from({ length: 6 }, () => id());
  const run = (sql, ...args) => raw.prepare(sql).run(...args);
  for (const u of [owner, caller, ...peers]) {
    run(
      `insert into users(id,created,age,mode,lang,seen,cap)
       values(?,unixepoch()-200000,1,?,'ja',unixepoch(),3)`,
      u,
      peers.includes(u) ? "answer" : "ask",
    );
  }
  run("insert or replace into config values('gc',unixepoch()+600)");
  run("insert or replace into secrets values('alias',?)", id());
  run(
    "insert into sessions values(?,?,unixepoch()+600)",
    createHash("sha256").update(token).digest("hex"),
    caller,
  );
  function post() {
    const p = id();
    run(
      `insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,
      unixepoch(),unixepoch()+600,0)`,
      p,
      owner,
    );
    return p;
  }
  const assign = (p, i) =>
    run(
      "insert into assignments values(?,?,?,unixepoch(),0)",
      p,
      peers[i],
      id(),
    );
  const answer = (p) =>
    run(
      "insert into responses values(?,?,?,'ok',unixepoch(),null,0)",
      id(),
      p,
      peers[0],
    );
  const count = (p) =>
    raw
      .prepare("select count(*) n from assignments where p=? and skip=0")
      .get(p).n;

  const hooks = {},
    pulses = [],
    samples = [];
  DB.prepare = (text) => {
    const q = prepare(text);
    const pulse = text.includes("end eligible");
    const pool = text.includes("with available_users as not materialized");
    const shortlist = text.includes("from shortlist as users");
    if (!pulse && !pool && !shortlist) return q;
    let hint;
    if (pulse) {
      const bind = q.bind.bind(q);
      q.bind = (...args) => {
        hint = args[1];
        const result = bind(...args);
        hooks.beforePulse?.();
        return result;
      };
    }
    const all = q.all;
    q.all = () => {
      const result = all();
      if (pulse) pulses.push({ hint, ...result.results[0] });
      if (pool) hooks.afterPool?.(result.results);
      if (shortlist) samples.push(result.results.length);
      return result;
    };
    return q;
  };

  async function sync(hub) {
    // Force a pulse without changing demand or answer-mode presence.
    run("update users set seen=unixepoch()-20 where id=?", caller);
    const n = pulses.length;
    const req = new Request("https://example.test/api/sync/events?cursor=1", {
      headers: { "X-NE3XS-Client": "1", cookie: "__Host-ne3xs=" + token },
    });
    const response = await api(req, {
      DB,
      stream: {},
      socketActor: caller,
      socketFrame: true,
      hub,
    });
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
    assert.equal(pulses.length, n + 1);
    return pulses.at(-1);
  }
  return { peers, post, assign, answer, count, sync, hooks, samples };
}

for (const initial of ["empty", "answered"]) {
  test(
    "a root committed after binding an " +
      initial +
      " epoch is routed on this pulse",
    async (t) => {
      const { post, assign, answer, count, sync, hooks } = setup(t);
      const old = initial === "answered" ? post() : null;
      if (old) {
        assign(old, 0);
        answer(old);
      }
      const cold = await sync();
      assert.equal(cold.hint, null);
      assert.equal(cold.eligible, -1);
      assert.ok(cold.epoch);
      assert.equal(cold.drained, old ? 0 : 1);
      const warm = await sync();
      assert.equal(warm.hint, cold.epoch);
      assert.equal(warm.epoch, cold.epoch);
      assert.equal(warm.eligible, -1);

      let pending;
      hooks.beforePulse = () => {
        pending = post();
      };
      const racing = await sync();
      assert.equal(racing.hint, cold.epoch);
      assert.notEqual(racing.epoch, cold.epoch);
      assert.ok(racing.eligible > 0);
      assert.equal(count(pending), 3);
      if (old) assert.equal(count(old), 1);
    },
  );
}

test("zero available responders never proves absence of demand at the same epoch", async (t) => {
  const { peers, post, count, sync } = setup(t);
  const pending = post();
  const hub = { online: new Set(), notify() {} };
  const offline = await sync(hub);
  assert.equal(offline.eligible, 0);
  assert.equal(count(pending), 0);
  // Only the live directory changes. No D1 mutation invalidates an incorrect hint.
  hub.online.add(peers[0]);
  const joined = await sync(hub);
  assert.equal(joined.epoch, offline.epoch);
  assert.notEqual(joined.hint, offline.epoch);
  assert.equal(joined.eligible, 1);
  assert.equal(count(pending), 1);
});

for (const [race, expected, candidates] of [
  ["full wave", 3, 0],
  ["answer", 1, 0],
  ["partial wave", 3, 4],
]) {
  test("global shortlist after concurrent " + race, async (t) => {
    const { post, assign, answer, count, sync, hooks, samples } = setup(t);
    const p = post();
    assign(p, 0);
    let planned;
    hooks.afterPool = (rows) => {
      planned = rows[0];
      if (race === "answer") answer(p);
      else {
        assign(p, 1);
        if (race === "full wave") assign(p, 2);
      }
    };
    await sync();
    assert.equal(planned.id, p);
    assert.equal(planned.occupied, 1);
    assert.equal(planned.wave, 3);
    assert.deepEqual(samples, [candidates]);
    assert.equal(count(p), expected);
  });
}
