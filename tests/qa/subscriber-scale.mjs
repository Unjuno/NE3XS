// node --expose-gc tests/qa/subscriber-scale.mjs 100000
// Functional microbenchmark of the real per-isolate signal registry only.
// No sockets, Worker, authentication, D1, network, or end-to-end latency.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { setImmediate as turn } from "node:timers/promises";
import { localHints } from "../../nexus/socket.mjs";

const count = Number(process.argv[2] ?? 100000);
const targets = 104 * 3;
assert(Number.isSafeInteger(count) && count >= targets && count <= 100000);
const scope = {},
  feed = localHints(scope),
  other = localHints({});
assert.equal(localHints(scope), feed);
assert.notEqual(feed, other);

const memory = {};
const cpu = cpus()[0];
let clockMHz = cpu.speed || null;
if (!clockMHz && process.platform === "linux") {
  try {
    clockMHz =
      Number(
        readFileSync("/proc/cpuinfo", "utf8").match(
          /cpu MHz\s*:\s*([\d.]+)/,
        )?.[1],
      ) || null;
  } catch {
    /* Clock may not be exposed by the host. */
  }
}
function sample(name) {
  // Report process snapshots, not a per-socket estimate. No GC inside a timer.
  globalThis.gc?.();
  const { heapUsed, rss } = process.memoryUsage();
  memory[name] = { heapUsed, rss };
}
const ms = (x) => Math.round(x * 1000) / 1000;
sample("start");
const ids = Array.from(
  { length: count },
  (_, i) => i.toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000",
);
const all = ids.map((_, i) => i);
const hits = new Uint32Array(count);
const expected = new Uint32Array(count);
const releases = [];
const latency = new Float64Array(count);
let start = 0;
const subscribe = (i) =>
  feed.subscribe(ids[i], () => {
    hits[i]++;
    latency[i] = performance.now() - start;
  });
sample("fixture");
start = performance.now();
for (let i = 0; i < count; i++) releases.push(subscribe(i));
const registerMs = ms(performance.now() - start);
assert.equal(feed.subscribers, count);
sample("registered");

let foreign = 0,
  extra = 0;
const dropOther = other.subscribe(ids[0], () => foreign++);
const dropTab = feed.subscribe(ids[0], () => extra++);
assert.equal(feed.subscribers, count);

// Spread 312 distinct recipients over the registry. Same-turn assignment
// and content hints for a recipient must coalesce into one callback per tab.
const chosen = Array.from({ length: targets }, (_, i) =>
  Math.floor((i * count) / targets),
);
async function burst(indices, duplicate) {
  for (const i of indices) expected[i]++;
  start = performance.now();
  for (const i of indices) {
    feed.assigned(ids[i]);
    if (duplicate) feed.notify(ids[i]);
  }
  await turn();
  const drainMs = ms(performance.now() - start);
  for (let i = 0; i < count; i++) {
    if (hits[i] !== expected[i])
      assert.fail("wrong wake count for subscriber " + i);
  }
  assert.equal(foreign, 0);
  const sorted = Float64Array.from(indices, (i) => latency[i]).sort();
  return {
    recipients: indices.length,
    duplicate,
    drainMs,
    callbackFromBurstStartMs: {
      p50: ms(
        (sorted[Math.floor((sorted.length - 1) / 2)] +
          sorted[Math.floor(sorted.length / 2)]) /
          2,
      ),
      p95: ms(sorted[Math.ceil(sorted.length * 0.95) - 1]),
      max: ms(sorted.at(-1)),
    },
  };
}
const targeted = await burst(chosen, true);
assert.equal(extra, 1);
dropTab();
assert.equal(feed.subscribers, count);
const full = [await burst(all, false), await burst(all, true)];
assert.equal(extra, 1);

// Close and replace listeners while their old signal promises are pending.
// An old hint must neither wake the replacement tab nor survive on the old one.
for (const i of chosen) {
  feed.notify(ids[i]);
  releases[i]();
  releases[i] = subscribe(i);
}
await turn();
assert.equal(feed.subscribers, count);
for (const i of chosen) assert.equal(hits[i], expected[i]);
const afterReconnect = await burst(chosen, false);
assert.equal(extra, 1);
other.notify(ids[0]);
await turn();
assert.equal(foreign, 1);
assert.equal(hits[0], expected[0]);
dropOther();
assert.equal(other.subscribers, 0);

sample("afterBursts");
start = performance.now();
for (const release of releases) release();
const unsubscribeMs = ms(performance.now() - start);
releases.length = 0;
assert.equal(feed.subscribers, 0);
for (const i of chosen) feed.notify(ids[i]);
await turn();
for (const i of chosen) assert.equal(hits[i], expected[i]);
sample("released");
console.log(
  JSON.stringify({
    scope:
      "Node localHints only, in-memory listeners, no WebSocket, network, authentication or D1",
    node: process.version,
    cpu: cpu.model,
    clockMHz,
    distinctSubscribers: count,
    registerMs,
    targeted,
    full,
    afterReconnect,
    unsubscribeMs,
    remaining: feed.subscribers,
    gcSnapshots: !!globalThis.gc,
    memoryBytes: memory,
    maxRssKiB: process.resourceUsage().maxRSS,
  }),
);
