// From repo root: node tests/qa/day-budget.mjs [D1_size_after_in_bytes [prior_month_hits]]
// Model only. No network and no changes to production metering or clocks.
import assert from "node:assert/strict";
import { budget } from "../../nexus/economy.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const actors = 100_000,
  daySeconds = 86_400,
  MiB = 2 ** 20;
const date = new Date("2026-12-28T00:00:00Z");
const prior = Number(process.argv[3] ?? 0);
const observedBytes = Number(process.argv[2] ?? 0);
for (const x of [prior, observedBytes])
  assert(Number.isSafeInteger(x) && x >= 0 && x < 1e12);

// Stop levels are evaluated by the real application at each cumulative hit.
// Preserve the exact floating-point comparison, including the equality edge.
function firstStop(bytes) {
  let lo = 0,
    hi = 1_000_000;
  assert.equal(budget(hi, bytes, date), 3);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (budget(mid, bytes, date) === 3) hi = mid;
    else lo = mid + 1;
  }
  assert.equal(budget(lo, bytes, date), 3);
  if (lo) assert(budget(lo - 1, bytes, date) < 3);
  return lo;
}

assert.equal(firstStop(0), 425001);
assert.equal(firstStop(512 * MiB), 0);
// Fixed cumulative monthly hit counts, independent of the optional prior.
// Find the largest whole byte for which the application still allows reads.
function maxBytesBeforeStop(hits) {
  let lo = 0,
    hi = 512 * MiB;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (budget(hits, mid, date) < 3) lo = mid;
    else hi = mid;
  }
  assert(budget(hits, lo, date) < 3);
  assert.equal(budget(hits, lo + 1, date), 3);
  assert(firstStop(lo) > hits && firstStop(lo + 1) <= hits);
  return { hits, maxBytes: lo };
}
const storageLimits = [200_000, 300_000, 320_000].map(maxBytesBeforeStop);
const storage = [
  ...new Set(
    [0, 64, 128, 160, 256, 384, 400, 512]
      .map((x) => x * MiB)
      .concat(observedBytes),
  ),
].sort((a, b) => a - b);
const headroom = storage.map((bytes) => {
  const firstStoppedHit = firstStop(bytes);
  const availableHits = Math.max(0, firstStoppedHit - 1 - prior);
  return {
    bytes,
    firstStoppedHit,
    availableHits,
    spareAfterUpgrades: availableHits - actors,
    spareAfterCachedLaunch: availableHits - 2 * actors,
    spareAfterHttpFirstLaunch: availableHits - 3 * actors,
    spareAfterBundledColdLaunch: availableHits - 3 * actors,
    spareAfterInlineColdLaunch: availableHits - 2 * actors,
  };
});
for (let i = 1; i < headroom.length; i++)
  assert(headroom[i].availableHits <= headroom[i - 1].availableHits);

// Counterfactual legacy demand if everyone could immediately reconnect.
// At a 5s fixed cadence, the old strictly-greater-than test closes on 1205s.
// Ignore other traffic, handshake delays and HTTP fallback in this comparison.
const oldPeriodSeconds = 1205;
const oldWaves = Math.ceil(daySeconds / oldPeriodSeconds);
const oldStopWave = Math.ceil(firstStop(0) / actors);
assert.equal(oldWaves, 72);
assert.equal(oldStopWave, 5);

// worker/index.ts charges a monthly hit for every upgrade and conventional
// HTTP request (including assets). A signed-in page loads / and opens live.
// Assume a valid session and a successful upgrade within 180 ms. A cold
// signed-in launch now embeds the module in the HTML. A warm navigation
// checks a local static module. An evicted or invalid cache costs one GET.
// A slow upgrade costs one extra initial HTTP sync. One attachment GET
// means one slot. No registration, upload or retry unless stated.
// Frames still require authentication and per-minute limits.
function scenario(name, upgrades, http) {
  const demand = upgrades + http;
  const hits = prior + demand;
  const pressure = budget(hits, observedBytes, date);
  return {
    name,
    upgrades,
    http,
    demand,
    pressure,
    pressureIfFirstOfMonth: budget(
      hits,
      observedBytes,
      new Date("2026-12-01T00:00:00Z"),
    ),
    spareHits: Math.max(0, firstStop(observedBytes) - 1 - prior) - demand,
    wouldHitStop: pressure === 3,
  };
}
const day = [
  scenario("legacy 20 min, upgrades only", actors * oldWaves, 0),
  scenario("stable sockets, upgrades only", actors, 0),
  scenario("cached signed-in page, fast WS first sync", actors, actors),
  scenario("cached, 10% slow upgrades with HTTP first sync", actors, 110_000),
  scenario("cached, all slow or previous HTTP-first sync", actors, 2 * actors),
  scenario("cached + 10% reconnects, 1 HTTP recovery each", 110_000, 110_000),
  scenario(
    "cached + all reconnect once, 1 HTTP recovery each",
    2 * actors,
    2 * actors,
  ),
  scenario("pre-bundle cold, CSS and JS only", actors, 3 * actors),
  scenario("pre-bundle cold, CSS, JS, crystal and favicon", actors, 5 * actors),
  scenario("bundled cold, fast WS first sync", actors, 2 * actors),
  scenario("bundled cold, 10% slow upgrades", actors, 210_000),
  scenario(
    "bundled cold, 10% slow upgrades + 10% one attachment GET",
    actors,
    220_000,
  ),
  scenario(
    "bundled cold, 10% reconnects with one HTTP recovery each",
    110_000,
    210_000,
  ),
  scenario(
    "bundled cold, 10% slow + 10% one attachment GET + 10% reconnect with HTTP recovery",
    110_000,
    230_000,
  ),
  scenario("bundled cold, all slow upgrades", actors, 3 * actors),
  scenario("cached, 2 single HTTP view receipts each", actors, 3 * actors),
  scenario("cached, 2 view receipts each on open WS", actors, actors),
  scenario("cached, 2 receipts each, 10% HTTP fallback", actors, 120_000),
  scenario("inline cold or verified local cache, fast WS", actors, actors),
  scenario("inline cold, 10% slow + 10% one attachment GET", actors, 120_000),
  scenario(
    "inline cold, 10% slow + 10% one attachment GET + 10% reconnect with HTTP recovery",
    110_000,
    130_000,
  ),
  scenario(
    "warm, 10% module fallback + 10% slow + 10% one attachment GET + 10% reconnect with HTTP recovery",
    110_000,
    140_000,
  ),
  scenario(
    "warm, all local cache reads fail, one external module each",
    actors,
    2 * actors,
  ),
];

// Additional work invisible to the monthly hit count. Illustrative periodic
// traffic, without dirty signals, retries, typing, throttling or RTT. The 30s
// row tests sensitivity only; cadence is not set by this script.
const periodic = [5, 30].map((intervalSeconds) => ({
  intervalSeconds,
  framesPerSecondMean: actors / intervalSeconds,
  framesPerDay: actors * (daySeconds / intervalSeconds),
  monthlyHitsAddedByFrames: 0,
}));

// Measure just the incremental cost of the legacy per-minute read quota
// table and its expiry index. No users, sessions, messages or passkeys.
// Fixed-width synthetic identifiers, 12 reads/minute per active account.
// Prior GC checked at 900s, with a 120s TTL. Estimate linear growth at
// illustrative retention lengths. Never treat SQLite pages as a D1 bill.
function quotaFootprint() {
  const raw = migrateSQLite(database(null, checkpoint)).raw;
  try {
    const sample = 2048;
    const pageSize = raw.prepare("pragma page_size").get().page_size;
    const used = () =>
      pageSize *
      (raw.prepare("pragma page_count").get().page_count -
        raw.prepare("pragma freelist_count").get().freelist_count);
    const base = used();
    const insert = raw.prepare(
      "insert into limits(k,n,expires) values(?,12,?)",
    );
    const minutes = [1, 3, 15, 18],
      measurements = [];
    const start = date.getTime() / 1000;
    raw.exec("begin");
    for (let i = 0; i < minutes.at(-1); i++) {
      const stamp = start + i * 60;
      for (let n = 0; n < sample; n++) {
        const user =
          n.toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000";
        insert.run(user + ":r" + Math.floor(stamp / 60), stamp + 120);
      }
      if (minutes.includes(i + 1)) {
        const measuredBytes = used() - base;
        measurements.push({
          retainedMinutes: i + 1,
          measuredBytes,
          projectedBytesFor100k: Math.round((measuredBytes * actors) / sample),
        });
      }
    }
    raw.exec("commit");
    assert.equal(
      raw.prepare("select count(*) n from limits").get().n,
      sample * minutes.at(-1),
    );
    return { sample, pageSize, measurements };
  } finally {
    raw.close();
  }
}

console.log(
  JSON.stringify({
    scope:
      "24h modeled demand at constant D1 size, unchanged application budget, no UTC month rollover. Negative spare means excess demand. No provider cost or capacity assertion. Only quota page deltas are local SQLite measurements.",
    actors,
    date,
    daySeconds,
    prior,
    observedBytes,
    legacyWithoutOtherLoadOrStorage: {
      oldPeriodSeconds,
      oldWaves,
      oldStopWave,
      firstStopSeconds: (oldStopWave - 1) * oldPeriodSeconds,
    },
    headroom,
    storageLimits,
    day,
    // Whole HTTP requests or upgrades only. Frame traffic and D1 still
    // consume resources. A signed-in cached launch is not repeated daily.
    withoutRollover: {
      cachedFastLaunch: 2 * actors,
      remaining: Math.max(0, firstStop(observedBytes) - 1 - prior) - 2 * actors,
      launchesAfterFirst: 0,
    },
    periodic,
    quotaFootprint: quotaFootprint(),
  }),
);
