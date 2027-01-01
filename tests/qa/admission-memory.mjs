import { singleWorker } from "../worker-options.mjs";
// Linux after npm run build. Each arm has one long-lived request. Compare
// per-reader and shared alarms and promises in a single execution context.
// Excludes credentials, sockets, the app and D1. RSS includes the runtime.
import { Miniflare, Log, LogLevel } from "miniflare";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
function sample() {
  for (const id of readdirSync("/proc")) {
    if (!/^\d+$/.test(id)) continue;
    try {
      const s = readFileSync("/proc/" + id + "/status", "utf8");
      if (
        !/^Name:\s+workerd$/m.test(s) ||
        Number(s.match(/^PPid:\s+(\d+)/m)?.[1]) !== process.pid
      )
        continue;
      return Number(s.match(/^VmRSS:\s+(\d+)/m)[1]);
    } catch {
      /* transient exit */
    }
  }
  throw Error("no child workerd sample");
}
async function workload(request, env, ctx) {
  const shared = new URL(request.url).pathname === "/shared";
  const batch = 192,
    rounds = 10000;
  for (let i = 0; i <= rounds; i++) {
    if (i % 1000 === 0) {
      const result = await env.SAMPLE.fetch("http://localhost/");
      if (!result.ok) throw Error("memory guard");
    }
    if (i === rounds) break;
    const group = { slots: [] };
    const job = new Promise((resolve) => setTimeout(resolve, 1)).then(() => {
      if (shared) {
        clearTimeout(group.alarm);
        group.done();
        group.done = group.wait = null;
      } else {
        for (const s of group.slots) s.done();
      }
    });
    ctx.waitUntil(job);
    const waits = Array.from({ length: batch }, async () => {
      const slot = {};
      group.slots.push(slot);
      if (shared) {
        group.wait ??= new Promise((resolve, reject) => {
          group.done = resolve;
          group.alarm = setTimeout(() => reject(Error("timeout")), 6000);
        });
        await group.wait;
      } else {
        let alarm;
        try {
          await new Promise((resolve, reject) => {
            slot.done = resolve;
            alarm = setTimeout(() => reject(Error("timeout")), 6000);
          });
        } finally {
          clearTimeout(alarm);
        }
      }
    });
    await Promise.all(waits);
  }
  return Response.json({ rounds, batch });
}
const cfg = JSON.parse(readFileSync("dist/server/wrangler.json"));
const runs = [];
for (const mode of ["per-reader", "shared", "shared", "per-reader"]) {
  const samples = [];
  let start;
  const mf = new Miniflare(singleWorker({
    host: "127.0.0.1",
    modules: true,
    compatibilityDate: cfg.compatibility_date,
    compatibilityFlags: cfg.compatibility_flags,
    log: new Log(LogLevel.ERROR),
    script: "export default {fetch:" + workload.toString() + "}",
    serviceBindings: {
      SAMPLE() {
        const rssKiB = sample();
        samples.push({
          round: 1000 * samples.length,
          rssKiB,
          elapsedMs: Math.round(performance.now() - start),
        });
        return new Response(null, { status: rssKiB < 640 * 1024 ? 204 : 503 });
      },
    },
  }));
  try {
    await mf.ready;
    start = performance.now();
    const response = await mf.dispatchFetch("http://localhost/" + mode);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { rounds: 10000, batch: 192 });
    assert.equal(samples.at(-1).round, 10000);
    assert(
      samples.at(-1).elapsedMs - samples[0].elapsedMs > 5000,
      "buffered samples",
    );
    runs.push({ mode, batch: 192, samples });
  } finally {
    await mf.dispose();
  }
}
console.log(JSON.stringify(runs));
