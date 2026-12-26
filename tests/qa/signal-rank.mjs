// From the project root: node tests/qa/signal-rank.mjs
// Only the response INSERT is metered. Each run starts with 200 assignments
// and the same timestamps. Check the stored history against a full rebuild.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

const migration = "0045_signal_rank.sql";
const forward = readFileSync("drizzle/" + migration, "utf8");
const rollback = readFileSync("scripts/rollback/" + migration, "utf8");
const original = readFileSync("drizzle/0041_incremental.sql", "utf8")
  .split("--> statement-breakpoint")
  .find((sql) => sql.includes("CREATE TRIGGER routing_refresh_3"));
assert.equal(rollback.split("--> statement-breakpoint").at(-1).trim(), original.trim());

const time = Math.floor(Date.now() / 1000);
const targets = ["p2", "p1", "p3", "p24", "p25", "p199", "p1"];
async function exercise(steps) {
  const { db, mf } = await fixture(checkpoint);
  try {
    await migrateD1(db);
    const apply = (sql) => db.batch(
      sql.split("--> statement-breakpoint").map((part) => db.prepare(part.trim())),
    );
    // Start on the previous trigger, including for the baseline. No older
    // migration is edited. Verify the upgrade on an already populated DB.
    await apply(rollback);
    await db.batch([
      db.prepare("update config set v=? where k='metrics_start'").bind(time - 500),
      db.prepare(`insert into users(id,created,age,mode,lang,seen,cap) values
        ('owner',?,1,'ask','ja',?,5), ('resp',?,1,'answer','ja',?,5)`)
        .bind(time - 600, time, time - 600, time),
      db.prepare(`with recursive seq(x) as (select 1 union all select x+1 from seq where x < 200)
        insert into prompts select 'p'||x,'owner','hello','[]','ja','t'||x,'adaptive',10,0,
        ?-x,?+600,x not in (1,2,3,24,25,199) from seq`).bind(time, time),
      // p2 and p1 tie on time. p2 has the later rowid, so its position is 0.
      db.prepare(`insert into assignments select id,'resp','alias',
        case when id='p2' then created+1 else created end,0 from prompts order by rowid`),
    ]);
    for (const step of steps) await apply(step);
    const reads = [], writes = [], snapshots = [];
    for (const [i, id] of targets.entries()) {
      const result = await db.prepare("insert into responses values(?,?,'resp','answer',?,null,0)")
        .bind("r" + i, id, time + i).run();
      const current = await db.prepare("select * from routing_stats where u='resp'").first();
      const rebuilt = await db.prepare("select * from routing_source where u='resp'").first();
      assert.deepEqual(current, rebuilt, "signal drift on " + id);
      assert.equal(current.answered, Math.min(i + 1, 6));
      assert.equal(JSON.parse(current.signals).length, 24);
      reads.push(result.meta.rows_read);
      writes.push(result.meta.rows_written);
      snapshots.push(current);
    }
    assert.deepEqual((await db.prepare("pragma foreign_key_check").all()).results, []);
    return { reads, writes, snapshots };
  } finally {
    await mf.dispose();
  }
}

const before = await exercise([]);
const after = await exercise([forward]);
const reverted = await exercise([forward, rollback]);
const reapplied = await exercise([forward, rollback, forward]);
for (const run of [after, reverted, reapplied]) {
  assert.deepEqual(run.snapshots, before.snapshots);
  assert.deepEqual(run.writes, before.writes);
}
for (let i = 0; i < 4; i++) {
  assert.ok(after.reads[i] < before.reads[i], "unbounded history scan for " + targets[i]);
  assert.ok(reapplied.reads[i] < reverted.reads[i]);
}
console.log(JSON.stringify({ targets, before:before.reads, after:after.reads, writes:after.writes }));
