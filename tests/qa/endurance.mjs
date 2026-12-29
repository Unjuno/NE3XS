// After npm run build, from the repo root:
// node tests/qa/endurance.mjs                         # 100000x104, one real day
// SOAK_SECONDS=20 node tests/qa/endurance.mjs 512x8   # pipeline check only
// ENDURANCE_DIR sets the parent of a fresh run directory. No resumption.
// All traffic stays in the local pair-scale fixture. No clock substitution.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const profile = process.argv[2] ?? "100000x104";
assert(
  /^\d+x\d+$/.test(profile) && process.argv.length <= 3,
  "expected usersxquestions",
);
const [users, questions] = profile.split("x").map(Number);
const config = {
  SOAK_SECONDS: 86400,
  POST_WAVES: 1,
  PRIOR_HITS: users,
  IDLE_PUSH: 1,
  PROBE_VERSION: 2,
  PROFILE_WRITES: 0,
  CADENCE_MS: 5000,
  CONNECT_BATCH: 128,
  ACTIVE_BATCH: 512,
  PIPELINE: 1,
  RESERVE_MIB: 1536,
};
for (const k of Object.keys(config))
  config[k] = Number(process.env[k] ?? config[k]);
const {
  SOAK_SECONDS: seconds,
  CADENCE_MS: cadence,
  RESERVE_MIB: reserve,
} = config;
assert(
  [users, questions, ...Object.values(config)].every(Number.isSafeInteger),
);
assert(users > questions && questions > 0 && config.PRIOR_HITS >= 0);
assert(
  [0, 1].includes(config.IDLE_PUSH) &&
    [1, 2].includes(config.PROBE_VERSION) &&
    [0, 1].includes(config.PROFILE_WRITES) &&
    reserve > 0 &&
    seconds > 0 &&
    cadence > 0,
);
assert(seconds * 1000 >= cadence && seconds * 1000 + 960000 <= 2147483647);

const start = performance.now();
const stamp = () => new Date().toISOString();
const began = stamp();
const parent = resolve(process.env.ENDURANCE_DIR ?? "test-results/endurance");
mkdirSync(parent, { recursive: true });
const dir = mkdtempSync(join(parent, began.replaceAll(":", "-") + "-"));
const entry = "tests/qa/pair-scale.mjs";
// Keep the aggregate report attributable even if the workspace is rebuilt.
function digest(files) {
  const hash = createHash("sha256");
  for (const file of files.sort()) {
    const content = readFileSync(file);
    hash.update(JSON.stringify([file, content.length])).update(content);
  }
  return hash.digest("hex");
}
const status = {
  state: "running",
  scope:
    "Single local workerd request, synthetic sessions, in-memory WebSocketPairs. Sampled activity only.",
  began,
  profile,
  config,
  monitorPid: process.pid,
  node: process.version,
  workerSha256: digest([
    "dist/server/wrangler.json",
    ...globSync("dist/server/**/*.js"),
  ]),
  // SQL-only candidates can change every row cost with identical JS.
  migrationsSha256: digest(globSync("drizzle/[0-9][0-9][0-9][0-9]_*.sql")),
  driverSha256: digest([
    entry,
    "tests/qa/pair-timing.mjs",
    "tests/qa/scale.mjs",
    "tests/qa/schema.mjs",
    "tests/qa/endurance.mjs",
  ]),
  minAvailableMiB: Infinity,
};
function save(file, object) {
  const path = join(dir, file);
  writeFileSync(path + ".tmp", JSON.stringify(object, null, 2) + "\n");
  renameSync(path + ".tmp", path);
}
function checkpoint() {
  status.updated = stamp();
  status.wallMs = Math.round(performance.now() - start);
  save("status.json", status);
}
function log(line) {
  appendFileSync(join(dir, "events.log"), stamp() + " " + line + "\n");
}
const group = process.platform !== "win32";
const child = spawn(process.execPath, [entry, ".", profile], {
  detached: group,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    ...config,
    ACTIVE_ROUNDS: "0",
    WORKER: "1",
    MIXED: "1",
    REAL_KEYS: "1",
    SOCKET_VIEWS: "1",
    POST_SYNC: "1",
    TIMEOUT_SECONDS: String(seconds + 900),
    WRANGLER_SEND_METRICS: "false",
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
  },
});
status.childPid = child.pid;
console.log(JSON.stringify({ dir, profile, began, config }));
let force, result;
function stop(reason) {
  if (status.stopReason) return;
  status.stopReason = reason;
  status.state = "stopping";
  const signal = (name) => {
    if (!child.pid) return;
    try {
      if (group) process.kill(-child.pid, name);
      else child.kill(name);
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
  };
  signal("SIGTERM");
  force = setTimeout(() => signal("SIGKILL"), 5000);
  log(reason);
  checkpoint();
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(sig, () => stop(sig));
child.on("error", (e) => stop(e.message));
const timer = setTimeout(() => stop("timeout"), (seconds + 960) * 1000);
// The memory floor is for all processes on the test host. Read it more
// frequently than progress checkpoints. Host OOM counts do not identify
// the victim, but let a failed local transport be investigated separately.
function hostKills() {
  if (process.platform !== "linux") return null;
  try {
    const count = readFileSync("/proc/vmstat", "utf8").match(
      /^oom_kill (\d+)$/m,
    );
    return count ? Number(count[1]) : null;
  } catch {
    return null;
  }
}
// Observe the dedicated test process group only. A host-wide drop in
// available memory is not evidence that this worker used all of it.
// RSS can double-count shared pages. Track anonymous RSS separately.
// CPU is cumulative per current group member. A role can lose CPU ticks
// when a child exits. Never add cutime/cstime to the child processes again.
// In pair-scale workerd contains both ends of the sockets and local D1.
function tickRate() {
  if (process.platform !== "linux") return null;
  try {
    const hz = Number(execFileSync("getconf", ["CLK_TCK"], {
      encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"],
    }));
    return Number.isSafeInteger(hz) && hz > 0 ? hz : null;
  } catch {
    return null;
  }
}
const ticksPerSecond = tickRate();
let memoryDue = 0;
function observeLoadMemory() {
  if (process.platform !== "linux" || !child.pid) return;
  // Linux can expose /proc without /task/*/children. Restrict the RSS
  // reads to the dedicated process group created by spawn(detached).
  let entries;
  try {
    entries = readdirSync("/proc");
  } catch {
    return;
  }
  const roles = {};
  let processes = 0,
    rssKiB = 0,
    anonymousKiB = 0,
    largestKiB = 0;
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const proc = "/proc/" + pid;
      const stat = readFileSync(proc + "/stat", "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[2]) !== child.pid) continue;
      const usage = readFileSync(proc + "/status", "utf8");
      const rss = Number(usage.match(/^VmRSS:\s+(\d+)/m)?.[1]);
      const anon = Number(usage.match(/^RssAnon:\s+(\d+)/m)?.[1]);
      if (!Number.isFinite(rss) || !Number.isFinite(anon)) continue;
      // Report whitelisted roles only, never names, PIDs or command lines.
      const role = Number(pid) === child.pid ? "controller"
        : /^Name:\s+workerd$/m.test(usage) ? "workerd" : "other";
      const entry = (roles[role] ??= {
        processes: 0, rssKiB: 0, anonymousKiB: 0, cpuTicks: 0,
      });
      entry.processes++;
      entry.rssKiB += rss;
      entry.anonymousKiB += anon;
      // fields starts at /proc/PID/stat field 3. utime and stime are 14/15.
      const ticks = Number(fields[11]) + Number(fields[12]);
      if (Number.isSafeInteger(ticks) && ticks >= 0 && entry.cpuTicks !== null)
        entry.cpuTicks += ticks;
      else entry.cpuTicks = null;
      processes++;
      rssKiB += rss;
      anonymousKiB += anon;
      largestKiB = Math.max(largestKiB, rss);
    } catch {
      /* optional telemetry, including on restricted procfs */
    }
  }
  if (!processes) return;
  const row = {
    atMs: Math.round(performance.now() - start),
    processes,
    rssKiB,
    anonymousKiB,
    largestKiB,
    ticksPerSecond,
    roles,
    availableMiB: status.availableMiB,
  };
  status.loadMemory = row;
  if (!status.memorySampleMs || row.atMs - status.memorySampleMs >= 15000) {
    log("load memory " + JSON.stringify(row));
    status.memorySampleMs = row.atMs;
  }
  if (!status.peakObservedRss || row.rssKiB > status.peakObservedRss.rssKiB)
    status.peakObservedRss = row;
  if (
    !status.lowestObservedRoom ||
    row.availableMiB < status.lowestObservedRoom.availableMiB
  )
    status.lowestObservedRoom = row;
}
status.hostOomKillsAtStart = hostKills();
function sample() {
  status.availableMiB = Math.floor(process.availableMemory() / 2 ** 20);
  status.minAvailableMiB = Math.min(
    status.minAvailableMiB,
    status.availableMiB,
  );
  if (performance.now() >= memoryDue || status.availableMiB < reserve) {
    observeLoadMemory();
    memoryDue = performance.now() + 5000;
  }
  if (status.availableMiB < reserve) stop("memory reserve reached");
  else if (!status.wallMs || performance.now() - start - status.wallMs >= 15000)
    checkpoint();
}
const monitor = setInterval(sample, 100);
sample();
function active(s) {
  return s?.minRecent === users && s.minResponders === users - questions;
}
function covered(s) {
  return s.rounds > 0 && s.acks + (s.proofs ?? 0) >= s.rounds * users;
}
createInterface({ input: child.stderr }).on("line", (line) => {
  log(line);
  const ready = line.match(/^pairs ready (\d+)/);
  if (ready) {
    status.ready = Number(ready[1]);
    checkpoint();
  }
  if (!line.startsWith("soak progress ")) return;
  try {
    const s = JSON.parse(line.slice("soak progress ".length));
    observeLoadMemory();
    status.progress = s;
    status.progressAt = stamp();
    checkpoint();
    // Missing a cumulative throughput checkpoint is recoverable. A past
    // drop in recent users is not. Record all such checkpoints and keep
    // both the end-to-end throughput gate and the strict gap metric.
    if (!covered(s)) {
      status.belowPaceChecks = (status.belowPaceChecks ?? 0) + 1;
      status.firstBelowPaceMs ??= s.elapsedMs;
      status.lastBelowPaceMs = s.elapsedMs;
      checkpoint();
    }
    if (!active(s)) stop("activity below target");
    if (s.closed > 0) stop("lost connection");
    if (
      config.IDLE_PUSH &&
      (s.expiredRenewals !== 0 || s.maxReadGapMs >= 45000 || s.lateRounds)
    )
      stop("presence coverage or sample deadline missed");
  } catch (e) {
    stop("invalid progress: " + e.message);
  }
});
createInterface({ input: child.stdout }).on("line", (line) => {
  log(line);
  try {
    if (result) throw Error("multiple worker reports");
    result = JSON.parse(line);
    save("result.json", result);
  } catch (e) {
    stop("invalid report: " + e.message);
  }
});
child.once("close", (code, signal) => {
  clearInterval(monitor);
  clearTimeout(timer);
  clearTimeout(force);
  const { metrics: m = {}, emp = {}, ...r } = result ?? {};
  const s = m.soak ?? {};
  const checks = {
    completed:
      !status.stopReason &&
      code === 0 &&
      r.status === "ok" &&
      r.stage === "complete",
    config:
      r.users === users &&
      r.questions === questions &&
      r.postWaves === config.POST_WAVES &&
      m.waves?.length === config.POST_WAVES &&
      r.soakSeconds === seconds &&
      r.cadenceMs === cadence &&
      r.activeBatch === config.ACTIVE_BATCH &&
      r.batch === config.CONNECT_BATCH &&
      r.pipeline === config.PIPELINE &&
      r.probeVersion === config.PROBE_VERSION &&
      r.profileWrites === !!config.PROFILE_WRITES &&
      r.priorHits === config.PRIOR_HITS &&
      (r.idlePush ?? false) === !!config.IDLE_PUSH &&
      r.realKeys === true &&
      r.mixed === true &&
      r.socketViews === true &&
      r.postSync === true,
    duration:
      s.elapsedMs >= seconds * 1000 &&
      performance.now() - start >= seconds * 1000,
    connections:
      m.open === users &&
      m.openAtEnd === users &&
      m.closed === 0 &&
      m.sent > 0 &&
      m.sent === m.acked,
    activity:
      active(s) &&
      covered(s) &&
      (!config.IDLE_PUSH || m.postSync?.expiredRenewals === 0) &&
      m.postSync?.recent === users &&
      m.postSync?.acks === users,
    cadence: s.cadenceMet === true,
    replies:
      m.unanswered === 0 &&
      m.firstVisibleMs != null &&
      m.visible === m.answers &&
      m.answers >= questions &&
      m.missedRecipients === 0 &&
      (!config.IDLE_PUSH || m.missingAssignments === 0) &&
      m.missedAskers === 0 &&
      m.missedVisible === 0,
    accounting:
      emp.hits === users + config.PRIOR_HITS &&
      emp.prompts === questions &&
      emp.answers === m.answers &&
      emp.rewards === emp.distinctRewards &&
      emp.wallets === emp.rewards * 1e6 &&
      emp.wrongRecipient === 0 &&
      emp.wrongPayout === 0 &&
      emp.mismatches === 0 &&
      emp.net === 0 &&
      emp.low >= 0,
  };
  const ok = Object.values(checks).every(Boolean);
  Object.assign(status, {
    hostOomKillsAtEnd: hostKills(),
    state: ok ? "complete" : status.stopReason ? "stopped" : "failed",
    code,
    signal,
    ended: stamp(),
    checks,
    reason: r.reason,
    finalSoak: m.soak,
    strictFiveSeconds: s.strictFiveSeconds,
    allPaceChecks: ok && !status.belowPaceChecks,
    fullScaleDay: ok && users >= 100000 && seconds >= 86400,
  });
  checkpoint();
  console.log(
    JSON.stringify({
      dir,
      state: status.state,
      checks,
      fullScaleDay: status.fullScaleDay,
    }),
  );
  process.exitCode = ok ? 0 : 1;
});
