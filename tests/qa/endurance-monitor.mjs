// Test the stop conditions with synthetic progress only. The stub cannot
// return a successful report and does not open any sockets or run workerd.
import test from "node:test";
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

function monitor(t, changes) {
  const dir = mkdtempSync(join(tmpdir(), "ne3xs-monitor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of ["tests/qa", "dist/server"])
    mkdirSync(join(dir, d), { recursive: true });
  for (const file of [
    "dist/server/wrangler.json",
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
    ...changes,
  };
  writeFileSync(
    join(dir, "tests/qa/pair-scale.mjs"),
    `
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
        RESERVE_MIB: "16",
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
test("an unproven sample interval stops an otherwise healthy run", (t) => {
  const report = monitor(t, { proofs: 2000, maxPresenceBoundSec: 46 });
  assert.equal(
    report.stopReason,
    "presence coverage or sample deadline missed",
  );
  assert.equal(report.state, "stopped");
});
