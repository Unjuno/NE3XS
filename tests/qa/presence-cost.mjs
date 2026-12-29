// Run: node tests/qa/presence-cost.mjs
// Count local D1 row operations, including indexes and triggers. Test a
// populated upgrade, downgrade and re-upgrade. Exclude DDL from steady state.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

const migration = "0047_answer_presence.sql";
const size = 64;
// Fixed times keep DAU rollovers and market_epoch transitions out of renewals.
// The routing SQL binds the same logical 45-second cutoff in every run.
const now = Date.parse("2025-01-15T03:00:00Z") / 1000;
const { db, mf } = await fixture(checkpoint);
const q = (sql, ...args) => db.prepare(sql).bind(...args);
const apply = (dir) =>
  db.batch(
    readFileSync(dir + "/" + migration, "utf8")
      .split("--> statement-breakpoint")
      .map((part) => db.prepare(part.trim())),
  );
const modes = ["ask", "idle", "answer"];
const ids = (mode) => Array.from({ length: size }, (_, i) => mode + i);

async function exercise() {
  const writes = {},
    reads = {};
  for (const mode of modes) {
    const batch = JSON.stringify(ids(mode));
    const registration = await q(
      `insert into users(id,created,age,mode)
       select value,?,1,? from json_each(?)`,
      now - 90000,
      mode,
      batch,
    ).run();
    const update = (time) =>
      q(
        "update users set seen=? where id in (select value from json_each(?))",
        time,
        batch,
      ).run();
    const initial = await update(now - 24);
    const renewal = await update(now);
    assert.equal(renewal.meta.changes, size);
    writes[mode] = {
      insert: registration.meta.rows_written,
      first: initial.meta.rows_written,
      renewal: renewal.meta.rows_written,
    };
  }
  const route = async (name, expected) => {
    const pool = await q(
      "select id from users where mode='answer' and seen>=? and active=1 and cap>0",
      now - 45,
    ).all();
    assert.deepEqual(pool.results.map((r) => r.id).sort(), expected.sort());
    reads[name] = pool.meta.rows_read;
    const lease = await q(
      "select min(seen)+46 as expiry from users where mode='answer' and seen>=?",
      now - 45,
    ).all();
    assert.equal(lease.results[0].expiry, now + 1);
    reads[name + "Lease"] = lease.meta.rows_read;
    const probe = await q(
      "select 1 from users where mode='answer' and seen>=? limit 1 offset 15",
      now - 45,
    ).all();
    assert.equal(probe.results.length, 1);
    reads[name + "Probe"] = probe.meta.rows_read;
  };
  const eligible = ["boundary", ...ids("answer")];
  await route("initial", eligible);
  await db.batch([
    q("update users set mode='answer' where id='ask0'"),
    q("update users set mode='ask' where id='answer0'"),
    q("update users set seen=0 where id='answer1'"),
    q("update users set active=0 where id='answer2'"),
    q("update users set cap=0 where id='answer3'"),
  ]);
  await route("changed", ["boundary", "ask0", ...ids("answer").slice(4)]);
  const dau = await q(
    "select dau from owner_daily where day_jst='2025-01-15'",
  ).first();
  assert.equal(dau.dau, modes.length * size);
  assert.deepEqual((await q("pragma foreign_key_check").all()).results, []);
  return { writes, reads };
}

try {
  await migrateD1(db);
  await apply("scripts/rollback");
  await q("update config set v=? where k='metrics_start'", now - 1000).run();
  // A lost range seek would visit all 2,048 stale answerers on a sparse pool.
  await q(
    `with recursive seq(n) as (select 1 union all select n+1 from seq where n<2048)
    insert into users(id,created,age,mode,seen)
    select 'stale'||n,?,1,'answer',? from seq`,
    now - 90000,
    now - 46,
  ).run();
  await q(
    "insert into users(id,created,age,mode,seen) values('boundary',?,1,'answer',?)",
    now - 90000,
    now - 45,
  ).run();
  const runs = [],
    ddl = [];
  for (const step of [null, "drizzle", "scripts/rollback", "drizzle"]) {
    if (step) {
      const operations = await apply(step);
      ddl.push({
        step,
        operations: operations.map(({ meta }) => ({
          read: meta.rows_read,
          written: meta.rows_written,
        })),
      });
    }
    runs.push(await exercise());
    await db.batch([
      q(
        "delete from users where id in (select value from json_each(?))",
        JSON.stringify(modes.flatMap(ids)),
      ),
      q("delete from daily_scratch"),
      q("delete from owner_daily"),
    ]);
  }
  const [before, after, reverted, reapplied] = runs;
  assert.deepEqual(reverted, before);
  assert.deepEqual(reapplied, after);
  assert.deepEqual(after.writes.answer, before.writes.answer);
  for (const mode of ["ask", "idle"])
    for (const key of ["insert", "first", "renewal"])
      assert.equal(before.writes[mode][key] - after.writes[mode][key], size);
  for (const [name, count] of Object.entries(after.reads))
    assert(count <= before.reads[name] && count < size * 3, name);
  // Negative control in this disposable fixture only. Measure why dropping
  // *all* timestamp indexes would make sparse responder pools expensive.
  await q("drop index answer_presence").run();
  const unindexed = await exercise();
  assert.equal(
    after.writes.answer.renewal - unindexed.writes.answer.renewal,
    size,
  );
  assert(
    unindexed.reads.initial >= 2048 && unindexed.reads.initialLease >= 2048,
  );
  console.log(
    JSON.stringify({
      usersPerMode: size,
      stale: 2048,
      before,
      after,
      unindexed,
      ddl,
    }),
  );
} finally {
  await mf.dispose();
}
