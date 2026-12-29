// Linux after npm run build: MALLOC_ARENA_MAX=2 node tests/qa/d1-memory.mjs
// Fresh local workerd per case, no WebSockets, app or fixture users.
// Two single requests and a same-volume control with 32 requests.
// Vary the size of one bound ASCII value. Keep SQL and result cardinality
// identical. RSS includes the local D1 service and worker runtime.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { Miniflare, Log, LogLevel } from "miniflare";

const cfg = JSON.parse(readFileSync("dist/server/wrangler.json"));
const concurrency = 16,
  block = 2048,
  blocks = 32;
const maxMs = 48000,
  limitKiB = 700 * 1024;

async function run(env, { bytes, concurrency, block, blocks }) {
  const text = "x".repeat(bytes - 6);
  let calls = 0,
    rowsRead = 0,
    rowsWritten = 0;
  const query = async (i) => {
    const result = await env.DB.prepare("select length(?) n")
      .bind(text + String(i).padStart(6, "0"))
      .all();
    if (
      result.results[0].n !== bytes ||
      !Number.isSafeInteger(result.meta.rows_read) ||
      !Number.isSafeInteger(result.meta.rows_written)
    )
      throw Error("missing result or D1 metadata");
    rowsRead += result.meta.rows_read;
    rowsWritten += result.meta.rows_written;
    calls++;
  };
  for (let b = 0; b < blocks; b++) {
    for (let j = 0; j < block; j += concurrency) {
      const base = calls;
      await Promise.all(
        Array.from({ length: concurrency }, (_, i) => query(base + i)),
      );
    }
    // Sampling callback is in-process and carries no database data.
    const response = await env.SAMPLE.fetch("http://localhost/");
    if (!response.ok) break;
  }
  return Response.json({ calls, rowsRead, rowsWritten });
}

function workerdPid() {
  return globSync("/proc/[0-9]*/comm")
    .find((file) => {
      try {
        if (readFileSync(file, "utf8").trim() !== "workerd") return false;
        const stat = readFileSync(file.replace(/comm$/, "stat"), "utf8");
        return (
          Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) ===
          process.pid
        );
      } catch {
        return false;
      }
    })
    ?.split("/")[2];
}

async function measure(bytes, requests = 1) {
  const samples = [];
  let pid,
    start,
    peakKiB = 0,
    timer;
  const reading = () => {
    const status = readFileSync("/proc/" + pid + "/status", "utf8");
    const workerdKiB = Number(status.match(/VmRSS:\s*(\d+)/)[1]);
    const nodeKiB = Math.ceil(process.memoryUsage.rss() / 1024);
    peakKiB = Math.max(peakKiB, workerdKiB + nodeKiB);
    return { ms: Math.round(performance.now() - start), workerdKiB, nodeKiB };
  };
  const mf = new Miniflare({
    host: "127.0.0.1",
    log: new Log(LogLevel.ERROR),
    modules: true,
    script: `export default { fetch(req,env) { return (${run.toString()})(env,${JSON.stringify({ bytes, concurrency, block, blocks: blocks / requests })}); } };`,
    compatibilityDate: cfg.compatibility_date,
    compatibilityFlags: cfg.compatibility_flags,
    d1Databases: ["DB"],
    serviceBindings: {
      SAMPLE() {
        const sample = reading();
        samples.push({ calls: (samples.length + 1) * block, ...sample });
        return new Response(null, {
          status: peakKiB < limitKiB && sample.ms < maxMs ? 204 : 503,
        });
      },
    },
  });
  try {
    assert.equal((await mf.ready).hostname, "127.0.0.1");
    pid = workerdPid();
    assert(pid, "isolated workerd missing");
    start = performance.now();
    const before = reading();
    timer = setInterval(reading, 200);
    const stats = { calls: 0, rowsRead: 0, rowsWritten: 0, requests: 0 };
    for (let n = 0; n < requests; n++) {
      const res = await mf.dispatchFetch("http://localhost/");
      assert.equal(res.status, 200);
      const part = await res.json();
      stats.calls += part.calls;
      stats.rowsRead += part.rowsRead;
      stats.rowsWritten += part.rowsWritten;
      stats.requests++;
      if (peakKiB >= limitKiB || performance.now() - start >= maxMs) break;
    }
    clearInterval(timer);
    assert.equal(stats.calls, block * samples.length);
    assert.equal(stats.rowsWritten, 0);
    const after = reading();
    return {
      bytes,
      ...stats,
      completed: samples.length === blocks,
      peakKiB,
      before,
      samples,
      after,
    };
  } finally {
    clearInterval(timer);
    await mf.dispose();
  }
}

const cpu = cpus();
const small = await measure(8);
const large = await measure(3072);
const segmented = await measure(8, blocks);
console.log(
  JSON.stringify({
    node: process.version,
    cpu: cpu[0].model,
    cpus: cpu.length,
    MHz:
      cpu[0].speed ||
      Number(
        readFileSync("/proc/cpuinfo", "utf8").match(
          /cpu MHz\s*:\s*([.0-9]+)/,
        )?.[1],
      ) ||
      null,
    concurrency,
    block,
    blocks,
    maxMs,
    limitKiB,
    small,
    large,
    segmented,
  }),
);
