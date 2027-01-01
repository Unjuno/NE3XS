import { singleWorker } from "../worker-options.mjs";
// After npm run build on Linux: MALLOC_ARENA_MAX=2 node tests/qa/pair-memory.mjs
// Single workerd request, real in-memory WebSocketPairs, local echo only.
// No NE3XS code, D1, authentication, TCP clients or presence updates.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { Miniflare, Log, LogLevel } from "miniflare";

async function echo(env, { pairs, batch, rounds, sampleEvery }) {
  const clients = [];
  let sent = 0,
    received = 0;
  function request(c) {
    if (c.pending) throw Error("overlapping echo");
    return new Promise((resolve) => {
      const id = ++sent;
      c.pending = { id, resolve };
      c.socket.send(JSON.stringify([id, 0, 1]));
    });
  }
  function incoming(event) {
    const c = this.client;
    const [id, status, body] = JSON.parse(event.data);
    if (id !== c.pending?.id || status !== 200 || !Number.isFinite(body))
      throw Error("echo mismatch");
    const pending = c.pending;
    c.pending = null;
    received++;
    pending.resolve(body);
  }
  function reflect({ data }) {
    const [key] = JSON.parse(data);
    this.send(JSON.stringify([key, 200, Date.now()]));
  }
  async function sample() {
    if (sent !== received) throw Error("missing echo");
    const res = await env.SAMPLE.fetch("http://localhost/");
    if (!res.ok) throw Error("control stopped");
  }
  for (let i = 0; i < pairs; i++) {
    const [socket, server] = Object.values(new WebSocketPair());
    socket.accept();
    server.accept();
    clients.push((socket.client = { socket, server, pending: null }));
    socket.addEventListener("message", incoming);
    server.addEventListener("message", reflect);
  }
  await sample();
  for (let round = 1; round <= rounds; round++) {
    for (let i = 0; i < pairs; i += batch)
      await Promise.all(clients.slice(i, i + batch).map(request));
    if (round % sampleEvery === 0) await sample();
  }
  if (
    !clients.every(
      (c) => c.socket.readyState === 1 && c.server.readyState === 1,
    )
  )
    throw Error("closed socket");
  return Response.json({ sent, received });
}

const config = { pairs: 2000, batch: 500, rounds: 800, sampleEvery: 40 };
const cfg = JSON.parse(readFileSync("dist/server/wrangler.json", "utf8"));
const info = cpus();
const report = {
  config,
  scope:
    "one workerd request with both sides of in-memory WS echo, no DB or application",
  node: process.version,
  cpu: info[0].model,
  logicalCpus: info.length,
  cpuMHz:
    info[0].speed ||
    Number(
      readFileSync("/proc/cpuinfo", "utf8").match(
        /cpu MHz\s*:\s*([.0-9]+)/,
      )?.[1],
    ) ||
    null,
  compatibilityDate: cfg.compatibility_date,
  samples: [],
};
const start = performance.now();
let pulse;
const mf = new Miniflare(singleWorker({
  host: "127.0.0.1",
  log: new Log(LogLevel.ERROR),
  modules: true,
  serviceBindings: {
    SAMPLE() {
      const sent = report.samples.length * config.pairs * config.sampleEvery;
      const sample = { sent, received: sent, ...pulse() };
      report.samples.push(sample);
      console.error(JSON.stringify(sample));
      return new Response(null, { status: report.stopReason ? 503 : 204 });
    },
  },
  script:
    "export default {fetch(req,env){return (" +
    echo.toString() +
    ")(env," +
    JSON.stringify(config) +
    ")}};",
  compatibilityDate: cfg.compatibility_date,
  compatibilityFlags: cfg.compatibility_flags,
}));
let monitor;
try {
  await mf.ready;
  const server = globSync("/proc/[0-9]*/comm")
    .find((file) => {
      try {
        if (readFileSync(file, "utf8").trim() !== "workerd") return false;
        const stat = readFileSync(file.slice(0, -4) + "stat", "utf8");
        return (
          Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) ===
          process.pid
        );
      } catch {
        return false;
      }
    })
    ?.split("/")[2];
  assert(server, "workerd subprocess missing");
  pulse = () => {
    const status = readFileSync("/proc/" + server + "/status", "utf8");
    const workerKiB = Number(status.match(/VmRSS:\s*(\d+)/)[1]);
    const anonymousKiB = Number(status.match(/RssAnon:\s*(\d+)/)[1]);
    const nodeKiB = Math.ceil(process.memoryUsage.rss() / 1024);
    const atMs = Math.round(performance.now() - start);
    const rssKiB = workerKiB + nodeKiB;
    report.peakRssKiB = Math.max(report.peakRssKiB ?? 0, rssKiB);
    if (!report.stopReason && (rssKiB >= 640 * 1024 || atMs >= 115000)) {
      report.stopReason = rssKiB >= 640 * 1024 ? "memory guard" : "time guard";
    }
    return { atMs, workerKiB, anonymousKiB, nodeKiB };
  };
  monitor = setInterval(() => {
    if (!report.stopReason) pulse();
  }, 100);
  const response = await mf.dispatchFetch("http://localhost/");
  assert.equal(response.status, 200);
  const counts = await response.json();
  assert.equal(counts.sent, counts.received);
  assert.equal(counts.sent, report.samples.at(-1).sent);
  assert.equal(report.samples.at(-1).received, config.rounds * config.pairs);
  assert(!report.stopReason);
  report.status = "ok";
} catch (error) {
  report.status = "failed";
  report.stopReason ??= error.message;
  process.exitCode = 1;
} finally {
  clearInterval(monitor);
  console.log(JSON.stringify(report));
  await mf.dispose();
}
