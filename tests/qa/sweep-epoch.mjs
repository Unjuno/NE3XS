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
  return {
    DB,
    run,
    pulses,
    peers,
    post,
    assign,
    answer,
    count,
    sync,
    hooks,
    samples,
  };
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

function cohort(t) {
  const { DB, run, pulses, post, count, hooks } = setup(t);
  const { raw } = DB;
  // Enter auth together, without relying on the order of crypto worker threads.
  t.mock.method(crypto.subtle, "digest", async (algo, data) => {
    assert.equal(algo, "SHA-256");
    return Uint8Array.from(createHash("sha256").update(data).digest()).buffer;
  });
  const sockets = [];
  const readers = Array.from({ length: 8 }, () => {
    const u = id(),
      token = id();
    const stream = {};
    sockets.push({ u, stream });
    run(
      "insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,'ask',unixepoch()-20)",
      u,
    );
    run(
      "insert into sessions values(?,?,unixepoch()+600)",
      createHash("sha256").update(token).digest("hex"),
      u,
    );
    return async (query = "") => {
      const response = await api(
        new Request("https://example.test/api/sync/events?cursor=0" + query, {
          headers: { "X-NE3XS-Client": "1", cookie: "__Host-ne3xs=" + token },
        }),
        {
          DB,
          stream,
          socketActor: u,
          socketFrame: true,
          feed: { localHint: true },
        },
      );
      if (response.ok) {
        const state = await response.json();
        assert.deepEqual(state.prompts, []);
        assert.deepEqual(state.replies, []);
      }
      return response.status;
    };
  });
  const send = () => Promise.all(readers.map((read) => read()));
  const touched = () =>
    raw
      .prepare(
        "select count(*) n from users where created=unixepoch()-200000 and mode='ask' and seen=unixepoch()",
      )
      .get().n;
  const before = touched();
  return {
    raw,
    run,
    send,
    readers,
    sockets,
    hooks,
    post,
    count,
    pulses,
    touched: () => touched() - before,
  };
}

for (const shared of [true, false]) {
  test(
    (shared ? "shared" : "individual") +
      " pulse respects concurrent presence changes",
    async (t) => {
      const { raw, run, sockets, hooks, readers, pulses } = cohort(t);
      // Bypass the empty-inbox shortcut. All readers have seen=now-20.
      run("update config set v=0 where k='gc'");
      const changes = [
        "seen=0",
        "seen=unixepoch()+1",
        "mode='answer'",
        "active=0",
        "stream_rev=stream_rev+1",
      ];
      let bound = 0;
      hooks.beforePulse = () => {
        // Pause between the authenticated read and the presence write.
        if (shared && ++bound !== readers.length) return;
        if (shared)
          changes.forEach((change, i) =>
            run("update users set " + change + " where id=?", sockets[i].u),
          );
        else
          run("update users set mode='answer',seen=0 where id=?", sockets[0].u);
      };
      if (shared) {
        assert.deepEqual(
          await Promise.all(readers.map((read) => read())),
          Array(8).fill(200),
        );
      } else {
        assert.equal(await readers[0]("&work=1"), 200);
        assert.equal(
          raw
            .prepare(
              "select count(*) n from daily_scratch where u=? and t=unixepoch()",
            )
            .get(sockets[0].u).n,
          1,
        );
      }
      assert.equal(pulses.length, 1);
      const now = Date.now() / 1000;
      const expected = shared
        ? [0, now + 1, now - 20, now - 20, now - 20, now, now, now]
        : [0];
      const seen = raw.prepare("select seen from users where id=?");
      expected.forEach((value, i) => {
        const { u, stream } = sockets[i];
        assert.equal(seen.get(u).seen, value);
        assert.equal(stream.lastPulse, value === now ? now : 0);
        assert.equal(stream.lastSeen, value === now ? now : now - 20);
      });
      assert.equal(
        raw.prepare("select sum(n) n from limits where k like '%:r%'").get().n,
        expected.length,
      );
    },
  );
}

test("simultaneous local pulses share only the market snapshot and refresh all admitted actors", async (t) => {
  const { raw, run, send, pulses, touched } = cohort(t);
  // Due maintenance prevents the empty-inbox shortcut.
  run("update config set v=0 where k='gc'");
  assert.deepEqual(await send(), Array(8).fill(200));
  assert.equal(pulses.length, 1);
  assert.equal(pulses[0].due, 1);
  assert.equal(touched(), 8);
  assert.equal(
    raw.prepare("select sum(n) n from limits where k like '%:r%'").get().n,
    8,
  );
  assert.equal(
    raw.prepare("select v-unixepoch() d from config where k='gc'").get().d,
    900,
  );
});

test("work accounting bypasses the shared pulse and a pending root is still dispatched", async (t) => {
  const { raw, readers, post, count, pulses } = cohort(t);
  const root = post();
  const results = await Promise.all(
    readers.map((read, i) => read(i < 2 ? "&work=1" : "")),
  );
  assert.deepEqual(results, Array(8).fill(200));
  assert.equal(pulses.length, 3);
  assert.equal(
    raw
      .prepare("select count(*) n from daily_scratch where t=unixepoch()")
      .get().n,
    2,
  );
  assert.equal(count(root), 3);
});

test("a failed shared presence transaction rolls back without repeating quota charges", async (t) => {
  const { raw, run, send, touched } = cohort(t);
  run("update config set v=0 where k='gc'");
  raw.exec(
    "create trigger fail_touch before update of seen on users begin select raise(abort,'interrupt'); end",
  );
  assert.deepEqual(await send(), Array(8).fill(503));
  assert.equal(touched(), 0);
  assert.equal(
    raw.prepare("select sum(n) n from limits where k like '%:r%'").get().n,
    8,
  );
  raw.exec("drop trigger fail_touch");
  assert.deepEqual(await send(), Array(8).fill(200));
  assert.equal(touched(), 8);
});
