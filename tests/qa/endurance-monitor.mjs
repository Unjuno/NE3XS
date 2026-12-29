// Test the stop conditions with synthetic progress only. The stub cannot
// return a successful report and does not open any sockets or run workerd.
import test from "node:test";
import { pairTiming } from "./pair-timing.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

function monitor(t, changes, reserve = "16", nested = false) {
  const dir = mkdtempSync(join(tmpdir(), "ne3xs-monitor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of ["tests/qa", "dist/server"])
    mkdirSync(join(dir, d), { recursive: true });
  for (const file of [
    "dist/server/wrangler.json",
    "tests/qa/pair-timing.mjs",
    "tests/qa/scale.mjs",
    "tests/qa/schema.mjs",
    "tests/qa/endurance.mjs",
  ])
    writeFileSync(join(dir, file), "");
  const progress = {
    rounds: 12,
    elapsedMs: 60015,
    minRecent: 128,
    minResponders: 124,
    acks: 100,
    proofs: 1400,
    closed: 0,
    lateRounds: 0,
    maxReadGapMs: 20500,
    maxPresenceBoundSec: 28,
    expiredRenewals: 0,
    ...changes,
  };
  writeFileSync(
    join(dir, "tests/qa/pair-scale.mjs"),
    `
    ${nested ? 'import { spawn } from "node:child_process"; const helper=spawn(process.execPath,["-e","setTimeout(()=>{},250)"]); await new Promise(resolve=>helper.once("spawn",resolve));' : ''}
    console.error("soak progress "+JSON.stringify(${JSON.stringify(progress)}));
    setTimeout(()=>process.exit(1),500);`,
  );
  const p = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./endurance.mjs", import.meta.url)), "128x4"],
    {
      cwd: dir,
      encoding: "utf8",
      timeout: 10000,
      env: {
        ...process.env,
        IDLE_PUSH: "1",
        RESERVE_MIB: reserve,
        ENDURANCE_DIR: dir,
        SOAK_SECONDS: "120",
      },
    },
  );
  assert.equal(p.status, 1, p.stderr);
  const root = JSON.parse(p.stdout.split("\n")[0]).dir;
  const report = JSON.parse(readFileSync(join(root, "status.json"), "utf8"));
  assert.equal(report.fullScaleDay, false);
  return report;
}

test("log a throughput shortfall without inventing a disconnect or waiving the final checks", (t) => {
  const report = monitor(t, {});
  assert.equal(report.belowPaceChecks, 1);
  assert.equal(report.firstBelowPaceMs, 60015);
  assert.equal(report.stopReason, undefined);
  assert.equal(report.checks.activity, false);
  assert.equal(report.allPaceChecks, false);
  assert.equal(report.state, "failed");
});
test("overcoverage cannot conceal missing responders", (t) => {
  const report = monitor(t, { proofs: 2000, minResponders: 123 });
  assert.equal(report.stopReason, "activity below target");
  assert.equal(report.state, "stopped");
});
test("a lapse between two samples stops an otherwise healthy run", (t) => {
  const report = monitor(t, {
    proofs: 2000,
    maxPresenceBoundSec: 46,
    expiredRenewals: 1,
  });
  assert.equal(
    report.stopReason,
    "presence coverage or sample deadline missed",
  );
  assert.equal(report.state, "stopped");
});

test("the local DB witness records a repaired 46 second lapse, but not an on-time renewal", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const fixture = readFileSync(
    new URL("./pair-scale.mjs", import.meta.url),
    "utf8",
  );
  const create = fixture.match(/"(create table qa_lapse [^"]+)"/)[1];
  const trigger = fixture.match(/(create trigger qa_renewal [\s\S]*?; end)/)[1];
  let now = 500;
  db.function("unixepoch", () => now);
  db.exec(
    "create table users(seen integer,mode text); insert into users values(500,'answer');",
  );
  db.exec(create);
  db.exec(trigger);
  const refresh = db.prepare("update users set seen=unixepoch()");
  const count = db.prepare(
    "select count(*) n from users where seen>=unixepoch()-45",
  );
  now += 45;
  refresh.run();
  assert.equal(db.prepare("select count(*) n from qa_lapse").get().n, 0);
  now += 41;
  assert.equal(count.get().n, 1);
  now += 5;
  refresh.run();
  assert.equal(count.get().n, 1);
  assert.deepEqual(
    db
      .prepare("select age,mode from qa_lapse")
      .all()
      .map(({ age, mode }) => [age, mode]),
    [[46, "answer"]],
  );
});

test("an impossible reserve interrupts the stub before any load begins", (t) => {
  const report = monitor(t, {}, String(Number.MAX_SAFE_INTEGER));
  assert.equal(report.stopReason, "memory reserve reached");
  assert.equal(report.state, "stopped");
  assert.equal(report.fullScaleDay, false);
});

test(
  "on Linux the load process group has a separate non-identifying RSS sample",
  { skip: process.platform !== "linux" },
  (t) => {
    const report = monitor(t, {}, "16", true);
    const row = report.loadMemory;
    assert(row?.processes >= 2);
    assert.equal(row.roles.controller.processes, 1);
    assert(row.roles.other.processes >= 1);
    const groups = Object.values(row.roles);
    assert(row.ticksPerSecond === null || row.ticksPerSecond > 0);
    assert(groups.every(r => Number.isSafeInteger(r.cpuTicks) && r.cpuTicks >= 0));
    for (const key of ["processes", "rssKiB", "anonymousKiB"])
      assert.equal(groups.reduce((n,r) => n + r[key], 0), row[key]);
    assert.match(report.migrationsSha256, /^[a-f0-9]{64}$/);
    assert(row.largestKiB > 0 && row.largestKiB <= row.rssKiB);
    assert(row.anonymousKiB >= 0 && row.anonymousKiB <= row.rssKiB);
    assert(row.availableMiB >= report.minAvailableMiB);
    assert.equal(report.peakObservedRss.rssKiB, row.rssKiB);
    assert.equal(report.fullScaleDay, false);
  },
);

test("pair latency distinguishes unsent work and frame RTT with bounded samples", () => {
  const clocks = pairTiming();
  assert.deepEqual(clocks.snapshot(), {});
  for (let i = 1; i <= 100; i++) clocks.add("sync", i);
  clocks.add("driverWait", 28000);
  clocks.add("ownerRead", 6499);
  clocks.add("ownerRead", 6500);
  clocks.add("ownerRead", 7711);
  const sample = clocks.snapshot();
  assert.deepEqual(sample.sync, { n: 100, p50: 50, p95: 95, p99: 99, max: 100, atLeast6500: 0 });
  assert.deepEqual(sample.driverWait, { n: 1, p50: 6500, p95: 6500, p99: 6500, max: 28000, atLeast6500: 1 });
  assert.deepEqual(sample.ownerRead, { n: 3, p50: 6500, p95: 6500, p99: 6500, max: 7711, atLeast6500: 2 });
  clocks.add("ownerRead", 0);
  assert.equal(sample.ownerRead.n, 3);
  assert.equal(clocks.snapshot().ownerRead.n, 4);
  assert.throws(() => clocks.add("sync", -1), /invalid frame timing/);
});
