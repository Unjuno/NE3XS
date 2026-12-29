// node tests/qa/quota-cost.mjs
// Local D1 row counts. Compare the same populated quota table before and
// after 0048, then roll back and repeat. Wall times include the D1 round trip.
// Exclude DDL, fixture setup and verification from each steady-state cost.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

const size = 300000,
  batch = 64;
const now = Date.UTC(2026, 11, 29) / 1000,
  minute = now / 60;
const sample = JSON.stringify(
  Array.from({ length: batch }, (_, i) => "sample-" + i),
);
const { db, mf } = await fixture(checkpoint);
const q = (sql, ...args) => db.prepare(sql).bind(...args);
async function measure(statement, expected) {
  const start = performance.now();
  const { meta } = await statement.run();
  const ms = Math.round((performance.now() - start) * 100) / 100;
  if (expected !== undefined) assert.equal(meta.changes, expected);
  return { read: meta.rows_read, written: meta.rows_written, ms };
}
const migrate = (dir) =>
  measure(q(readFileSync(dir + "/0048_quota_expiry.sql", "utf8")));
// Three successive expiry cohorts. The high-density sweep deletes another
// 149,700 rows. The final 150,000 rows sit exactly on its strict boundary.
async function seed(n) {
  await q(
    `with recursive seq(i) as (select 1 union all select i+1 from seq where i<?)
    insert into limits select printf('%036d:r%d',i,?-case when i<=300 then 4 when i<=150000 then 3 else 2 end),
    1+i%12,?-case when i<=300 then 120 when i<=150000 then 60 else 0 end from seq`,
    n,
    minute,
    now,
  ).run();
}
const special = [
  ["award:prompt", 3, now + 86400],
  ["held:free-question", 1, now + 3600],
  ["held:r" + minute, 90, now + 120],
  ["held:w" + minute, 60, now + 120],
];
async function verify(indexed) {
  const index = await q(
    "select count(*) n from sqlite_master where type='index' and name='limit_expiry'",
  ).first();
  assert.equal(index.n, +indexed);
  assert.match(
    (await q("select sql from sqlite_master where name='limits'").first()).sql,
    /without rowid/i,
  );
  assert.equal(
    (await q("select count(*) n from limits").first()).n,
    size + special.length,
  );
  for (const [k, n, expires] of special)
    assert.deepEqual(await q("select * from limits where k=?", k).first(), {
      k,
      n,
      expires,
    });
  // Match all keys, counts and expiry values, including expired rows.
  assert.equal(
    (
      await q(`select count(*) n from limits l left join original o on l.k=o.k
    where o.k is null or l.n is not o.n or l.expires is not o.expires`).first()
    ).n,
    0,
  );
}
async function run(indexed) {
  await verify(indexed);
  const counters = {};
  const suffix = ":r" + minute,
    past = ":r" + (minute - 3);
  const debit = (key, expires) =>
    q(
      `insert into limits select value||?,1,? from json_each(?) where true
      on conflict(k) do update set n=n+1 where n<90`,
      key,
      expires,
      sample,
    );
  await debit(past, now - 60).run();
  counters.first = await measure(debit(suffix, now + 120), batch);
  counters.repeat = await measure(debit(suffix, now + 121), batch);
  counters.prune = await measure(
    q(
      "delete from limits where k in (select value||? from json_each(?)) and expires<?",
      past,
      sample,
      now,
    ),
    batch,
  );
  assert.equal(
    (
      await q(
        "delete from limits where k in (select value||? from json_each(?)) and n=2 and expires=?",
        suffix,
        sample,
        now + 120,
      ).run()
    ).meta.changes,
    batch,
  );
  const sweep = (cutoff, n) =>
    measure(q("delete from limits where expires<?", cutoff), n);
  counters.empty = await sweep(now - 120, 0);
  counters.sparse = await sweep(now - 60, 300);
  counters.dense = await sweep(now, 149700);
  assert.equal(
    (await q("select count(*) n from limits where expires=?", now).first()).n,
    150000,
  );
  await seed(150000);
  return counters;
}
try {
  await migrateD1(db);
  await migrate("scripts/rollback");
  await seed(size);
  await db.batch(
    special.map((row) => q("insert into limits values(?,?,?)", ...row)),
  );
  await q(
    "create table original(k text primary key,n integer,expires integer) without rowid",
  ).run();
  await q("insert into original select * from limits").run();
  const runs = [],
    ddl = [];
  for (const dir of [null, "drizzle", "scripts/rollback", "drizzle"]) {
    if (dir) ddl.push({ dir, ...(await migrate(dir)) });
    runs.push(await run(dir !== "drizzle"));
  }
  await verify(false);
  const [before, after, reverted, reapplied] = runs;
  for (const name of Object.keys(before)) {
    for (const metric of ["read", "written"]) {
      assert.equal(before[name][metric], reverted[name][metric]);
      assert.equal(after[name][metric], reapplied[name][metric]);
    }
  }
  assert.equal(before.first.written - after.first.written, batch);
  // This local D1 version counts the index insertion, but the deletion of
  // an index entry does not add to the reported rows_written on DELETE.
  for (const name of ["repeat", "prune", "empty", "sparse", "dense"])
    assert.equal(before[name].written, after[name].written);
  assert(after.empty.read >= size && before.empty.read < size);
  console.log(
    JSON.stringify({
      size,
      batch,
      protected: special.length,
      before,
      after,
      reverted,
      reapplied,
      ddl,
    }),
  );
} finally {
  await mf.dispose();
}
