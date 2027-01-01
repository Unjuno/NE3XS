import { singleWorker } from "../worker-options.mjs";
// npm run build, then from the checkout on Linux:
// PRIOR_HITS=120000 POST_WAVES=3 SOAK_SECONDS=60 node tests/qa/split-live.mjs . 10000x106
// Repeat with DRIVER_CONTROL=workerd for an echo-only TCP ceiling (no auth,
// posts, notifications or D1). IDLE_PUSH=0 disables optional quiet proofs.
// Driver and workerd have independent event loops. The parent hosts Miniflare
// and samples the actual Worker, without sharing its timers with the driver.
import assert from "node:assert/strict";
import { fork, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { monitorEventLoopDelay, createHistogram } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

const [users, questions] = (process.argv[3] ?? "200x8").split("x").map(Number);
const {
  SOAK_SECONDS = 60,
  POST_WAVES = 1,
  CONNECT_BATCH = 64,
  PRIOR_HITS = 0,
  IDLE_PUSH = "1",
  PROBE_VERSION = 2,
  DRIVER_CONTROL = "",
  DIRECT_WORKER = "",
} = process.env;
const seconds = Number(SOAK_SECONDS),
  waves = Number(POST_WAVES),
  batch = Number(CONNECT_BATCH),
  prior = Number(PRIOR_HITS),
  probe = IDLE_PUSH === "1" ? Number(PROBE_VERSION) : 0,
  control = DRIVER_CONTROL === "workerd",
  direct = DIRECT_WORKER === "1";
assert(
  [users, questions, seconds, waves, batch].every(
    (n) => Number.isSafeInteger(n) && n > 0,
  ),
);
assert(
  users > questions &&
    waves <= questions &&
    seconds >= waves * 5 &&
    seconds <= 86400,
);
assert(Number.isSafeInteger(prior) && prior >= 0 && [0, 1, 2].includes(probe));
assert(["", "workerd"].includes(DRIVER_CONTROL));
const round = (n) => Math.round(n * 10) / 10;
const clock = () => performance.now();
const stats = (h, scale = 1e3) =>
  h.count
    ? {
        n: h.count,
        min: round(h.min / scale),
        p50: round(h.percentile(50) / scale),
        p95: round(h.percentile(95) / scale),
        max: round(h.max / scale),
      }
    : null;
const record = (h, t) => h.record(Math.max(1, Math.round(t * 1000)));
const eventLoop = monitorEventLoopDelay({ resolution: 10 });
eventLoop.enable();

// Only in this test wrapper. Record handler arrivals and successful send()
// calls separately. A bounded ring can correlate a missed ACK by synthetic
// frame sequence, without retaining cookies, actors, commands or payloads.
function install() {
  const counts = {
    received: 0,
    handlersDone: 0,
    maxHandlerMs: 0,
    acks: 0,
    hints: 0,
    throws: 0,
    throwKinds: {},
    throwCauses: {},
    statements: 0,
    rowsRead: 0,
    rowsWritten: 0,
    missing: 0,
  };
  const ring = new Uint32Array(262144),
    states = new Uint8Array(ring.length),
    arrived = new Float64Array(ring.length),
    finished = new Float64Array(ring.length);
  const mark = (s, state) => {
    const seq = Number(s.slice(1, s.indexOf(",")));
    if (!Number.isSafeInteger(seq) || seq <= 0) return false;
    const k = seq % ring.length;
    if (state === 1) {
      arrived[k] = Date.now();
      finished[k] = 0;
    } else finished[k] = Date.now();
    ring[k] = seq;
    states[k] = state;
    return true;
  };
  const proto = WebSocket.prototype,
    on = proto.addEventListener,
    send = proto.send;
  proto.addEventListener = function (type, fn, ...args) {
    if (type !== "message") return on.call(this, type, fn, ...args);
    return on.call(
      this,
      type,
      async function (event) {
        const start = Date.now();
        counts.received++;
        mark(event.data, 1);
        try {
          return await fn.call(this, event);
        } finally {
          counts.handlersDone++;
          counts.maxHandlerMs = Math.max(
            counts.maxHandlerMs,
            Date.now() - start,
          );
        }
      },
      ...args,
    );
  };
  proto.send = function (data, ...args) {
    let result;
    try {
      result = send.call(this, data, ...args);
    } catch (e) {
      counts.throws++;
      const kind = data.startsWith('["quiet"')
        ? "quiet"
        : data.startsWith('["dirty"')
          ? "dirty"
          : data.startsWith('["local"')
            ? "local"
            : /^\[\d/.test(data)
              ? "ack"
              : "other";
      const cause = /different request|different context/i.test(e.message)
        ? "context"
        : /outside.*request|no.*context/i.test(e.message)
          ? "outside"
          : /closed|closing|disconnected/i.test(e.message)
            ? "closed"
            : /cancel|expired|abort/i.test(e.message)
              ? "canceled"
              : "other";
      counts.throwKinds[kind] = (counts.throwKinds[kind] ?? 0) + 1;
      counts.throwCauses[cause] = (counts.throwCauses[cause] ?? 0) + 1;
      mark(data, 3);
      throw e;
    }
    if (mark(data, 2)) counts.acks++;
    else counts.hints++;
    return result;
  };
  return {
    snapshot(seq) {
      const k = seq % ring.length;
      return {
        ...counts,
        timeoutReceivedAt: seq && ring[k] === seq ? arrived[k] : undefined,
        timeoutSentAt:
          seq && ring[k] === seq ? finished[k] || undefined : undefined,
        timeoutStage: seq
          ? ring[k] !== seq
            ? "absent-or-evicted"
            : ["", "received", "send-returned", "send-threw"][states[k]]
          : undefined,
      };
    },
    observe(channel, r, w) {
      if (!Number.isFinite(r) || !Number.isFinite(w)) {
        counts.missing++;
        return;
      }
      counts.statements++;
      counts.rowsRead += r;
      counts.rowsWritten += w;
    },
  };
}
function echo() {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.addEventListener("message", ({ data }) => {
    const [seq] = JSON.parse(data);
    server.send(JSON.stringify([seq, 200, Date.now()]));
  });
  return new Response(null, { status: 101, webSocket: client });
}

async function coordinate() {
  const { Miniflare, Log, LogLevel } = await import("miniflare");
  const { prepare, audit } = await import("./scale.mjs");
  const { database } = await import("../db.mjs");
  const { checkpoint } = await import("./schema.mjs");
  const cfg = JSON.parse(readFileSync("dist/server/wrangler.json"));
  const wrapper = `
 ${control ? "" : 'import worker from "./index.js";'}
 const probe=(${install.toString()})();
 export default { fetch(req,env,ctx){
   const u=new URL(req.url);
   if(u.pathname==="/__qa/progress")return Response.json(probe.snapshot(Number(u.searchParams.get("seq"))));
   ${control ? "return (" + echo.toString() + ")()" : "return worker.fetch(req,{DB:env.DB,BUCKET:env.BUCKET,NE3XS_TEST_OBSERVER:probe.observe},ctx)"}
 }};`;
  const paths = globSync("dist/server/**/*.js").sort();
  const hash = createHash("sha256");
  for (const path of paths) hash.update(readFileSync(path));
  const mf = new Miniflare(singleWorker({
    host: "127.0.0.1",
    log: new Log(LogLevel.ERROR),
    handleStructuredLogs({ message }) { console.error(message); },
    unsafeDirectSockets: direct ? [{ host: "127.0.0.1", port: 0 }] : undefined,
    modulesRoot: "dist/server",
    modules: [
      { type: "ESModule", path: "dist/server/qa-split.js", contents: wrapper },
      ...paths.map((path) => ({ type: "ESModule", path })),
    ],
    compatibilityDate: cfg.compatibility_date,
    compatibilityFlags: cfg.compatibility_flags,
    d1Databases: ["DB"],
    r2Buckets: ["BUCKET"],
  }));
  const t = clock(),
    cpu = cpus(),
    report = {
      users,
      questions: control ? 0 : questions,
      seconds,
      waves: control ? 0 : waves,
      batch,
      priorHits: control ? 0 : prior,
      probe: control ? 0 : probe,
      direct,
      control,
      node: process.version,
      cpu: cpu[0].model,
      logicalCpus: cpu.length,
      cpuMHz:
        cpu[0].speed ||
        Number(
          readFileSync("/proc/cpuinfo", "utf8").match(
            /cpu MHz\s*:\s*([.0-9]+)/,
          )?.[1],
        ) ||
        null,
      serverSHA256: control ? null : hash.digest("hex"),
      scope: control
        ? "workerd echo over loopback, no application"
        : "local compiled Worker, independent Node ws client, real TCP loopback and synthetic sessions, immediate simulated replies",
    };
  let child, interval, monitor;
  try {
    const base = direct ? await mf.unsafeGetDirectURL() : await mf.ready;
    assert.equal(base.hostname, "127.0.0.1");
    const db = await mf.getD1Database("DB");
    let actors;
    if (!control) {
      const raw = database(null, checkpoint).raw;
      try {
        const defs = raw
          .prepare(
            "select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by case type when 'table' then 0 when 'index' then 1 when 'view' then 2 else 3 end,rowid",
          )
          .all();
        await db.batch(defs.map(({ sql }) => db.prepare(sql)));
        for (const { k, v } of raw.prepare("select k,v from config").all())
          await db.prepare("insert into config values(?,?)").bind(k, v).run();
      } finally {
        raw.close();
      }
      actors = await prepare(db);
      if (prior)
        await db
          .prepare(
            "insert into request_meter values(strftime('%Y-%m','now'),?)",
          )
          .bind(prior)
          .run();
      await db.batch([
        db.prepare("update users set seen=0"),
        db.prepare("update sessions set expires=unixepoch()+2592000"),
        db.prepare(
          "insert into keys(id,u,pub,counter) select lower(hex(randomblob(16))),id,hex(randomblob(80)),0 from users",
        ),
      ]);
    }
    const hz = Number(execFileSync("getconf", ["CLK_TCK"]));
    const proc = (pid) => {
      const file = readFileSync("/proc/" + pid + "/stat", "utf8");
      return file.slice(file.lastIndexOf(")") + 2).split(" ");
    };
    const server = globSync("/proc/[0-9]*/comm")
      .find((path) => {
        try {
          return (
            readFileSync(path, "utf8").trim() === "workerd" &&
            Number(proc(path.split("/")[2])[1]) === process.pid
          );
        } catch {
          return false;
        }
      })
      ?.split("/")[2];
    assert(server, "workerd subprocess missing");
    const sampleCpu = (pid) => {
      const fields = proc(pid);
      return {
        cpuMs: round(((+fields[11] + +fields[12]) * 1000) / hz),
        rssKiB: Number(
          readFileSync("/proc/" + pid + "/status", "utf8").match(
            /VmRSS:\s*(\d+)/,
          )[1],
        ),
      };
    };
    const start = clock(),
      before = sampleCpu(server);
    const samples = (report.samples = []);
    const sample = async (seq = 0) => {
      const at = clock();
      const res = await mf.dispatchFetch(
        "http://localhost/__qa/progress?seq=" + seq,
      );
      assert.equal(res.status, 200);
      const worker = await res.json(),
        cpu = sampleCpu(server);
      const item = {
        atMs: round(at - start),
        worker,
        cpuMs: round(cpu.cpuMs - before.cpuMs),
        rssKiB: cpu.rssKiB,
        probeMs: round(clock() - at),
      };
      if (!control)
        item.active = await db
          .prepare(
            "select count(*) recent, sum(mode='answer') responders from users where active=1 and seen>=unixepoch()-45",
          )
          .first();
      samples.push(item);
      console.error("tcp progress", JSON.stringify(item));
    };
    child = fork(new URL(import.meta.url), process.argv.slice(2), {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const output = await new Promise((resolve, reject) => {
      child.on("message", resolve);
      child.on("error", reject);
      child.on("exit", (code) => reject(Error("driver exited " + code)));
      child.send({ origin: base.origin, actors });
      interval = setInterval(() => {
        if (!monitor)
          monitor = sample()
            // Do not discard the independent client's verdict when an
            // in-process progress request fails. Still fail the full audit.
            .catch(error=>{
              (report.monitorErrors??=[]).push({
                atMs:round(clock()-start),
                type:error.name,code:error.cause?.code
              });
            })
            .finally(() => {
              monitor = null;
            });
      }, 5000);
    });
    clearInterval(interval);
    const { timedOutKey, ...result } = output;
    Object.assign(report, result);
    // A wedged server must not erase the independent driver's report.
    let stop;
    try {
      await Promise.race([
        (async () => {
          await monitor;
          await sample(timedOutKey);
        })(),
        new Promise((_, reject) => {
          stop = setTimeout(
            () => reject(Error("terminal diagnostics timeout")),
            12000,
          );
        }),
      ]);
    } finally {
      clearTimeout(stop);
    }
    report.lastSample = samples.pop();
    report.coordinatorLoopMs = stats(eventLoop, 1e6);
    if (report.status === "ok") {
      const { worker, active } = report.lastSample;
      assert.equal(worker.received, report.metrics.sent);
      assert.equal(worker.acks, report.metrics.acked);
      assert.equal(worker.throws + worker.missing, 0);
      if (!control) {
        assert.equal(active.recent, users);
        assert(worker.statements > 0);
        const emp = (report.emp = await audit(db));
        assert.equal(emp.hits, prior + users);
        assert.equal(emp.prompts, questions);
        assert.equal(emp.answers, report.metrics.answers);
        assert.equal(emp.rewards, emp.distinctRewards);
        assert.equal(emp.wallets, emp.rewards * 1e6);
        assert.equal(emp.wrongRecipient + emp.wrongPayout + emp.mismatches, 0);
        assert.equal(emp.net ?? 0, 0);
        assert(emp.low >= 0);
      }
      assert(!report.monitorErrors, "progress monitor failed");
    }
  } catch (e) {
    report.status = "failed";
    if (report.reason) report.auditError = e.message.slice(0, 200);
    else report.reason = e.message.slice(0, 200);
    console.error(e.stack?.slice(0, 400));
  } finally {
    clearInterval(interval);
    report.elapsedMs = round(clock() - t);
    report.coordinatorLoopMs ??= stats(eventLoop, 1e6);
    if (report.status !== "ok") process.exitCode = 1;
    child?.kill();
    // Finish writing the report even when the runtime is stuck in teardown.
    // On a diagnostic timeout, samples contains only completed periodic probes.
    try {
      await new Promise((resolve, reject) =>
        process.stdout.write(JSON.stringify(report) + "\n", (err) =>
          err ? reject(err) : resolve(),
        ),
      );
    } finally {
      await mf.dispose();
    }
  }
}

async function driver({ origin, actors }) {
  const url = new URL("/api/live?q=1&ui=simple", origin);
  assert.equal(url.hostname, "127.0.0.1");
  url.protocol = "ws:";
  if (probe && !control) url.searchParams.set("probe", probe);
  const began = clock(),
    m = {
      connected: 0,
      ready: 0,
      local: 0,
      sent: 0,
      acked: 0,
      dirty: 0,
      proofs: 0,
      closed: 0,
      peakOutstanding: 0,
      bytesIn: 0,
      bytesOut: 0,
      maxEvidenceGapMs: 0,
      over5s: 0,
    };
  const clients = [],
    frame = createHistogram(),
    lag = createHistogram(),
    activeLag = createHistogram(),
    activeFrame = createHistogram();
  const posted = new Map(),
    delivered = new Map(),
    answers = new Map(),
    reply = new Map(),
    visible = new Map(),
    viewed = new Set(),
    decoded = new Set();
  let stage = "connect",
    start,
    active = 0,
    timedOutKey,
    fail;
  const failed = new Promise((_, reject) => {
    fail = reject;
  });
  const absorb = (rows, change) =>
    !change
      ? rows
      : change.map((x) => {
          if (typeof x === "object" && !Array.isArray(x))
            return { id: x.id, p: x.p };
          const row = rows[Array.isArray(x) ? x[0] : x];
          assert(row, "missing delta row");
          return row;
        });
  function send(c, route, payload) {
    assert(!c.pending, "overlap");
    const id = ++m.sent;
    m.peakOutstanding = Math.max(m.peakOutstanding, id - m.acked);
    const data = JSON.stringify(
      payload
        ? [id, route, JSON.stringify(payload), randomUUID(), 1]
        : [id, route, c.v],
    );
    m.bytesOut += Buffer.byteLength(data);
    c.key = payload ? 0 : id;
    c.grant = 0;
    c.issued = clock();
    return new Promise((resolve, reject) => {
      const issued = Date.now();
      const timer = setTimeout(() => {
        if (!timedOutKey) {
          timedOutKey = id;
          m.timeoutIssuedAt = issued;
          m.timeoutAt = Date.now();
          m.timeoutBufferedBytes = c.ws.bufferedAmount;
        }
        reject(Error("6500ms deadline " + (payload ? route : "read")));
      }, 6500);
      c.pending = { id, timer, resolve, reject, operation: payload ? route : "sync" };
      c.ws.send(data);
    });
  }
  function evidence(c, now) {
    if (c.evidence && stage === "active") {
      const gap = now - c.evidence;
      m.maxEvidenceGapMs = Math.max(m.maxEvidenceGapMs, round(gap));
      if (gap > 5000) m.over5s++;
    }
    c.evidence = now;
  }
  async function read(c) {
    const data = await send(c, c.p ? "sync/events?cursor=0&wait=" + c.p : 0);
    c.checked = clock();
    evidence(c, c.checked);
    if (control) {
      c.v = 1;
      return;
    }
    if (!c.v) {
      assert.equal(data.full.mode, c.ask ? "ask" : "answer");
      assert.equal(data.full.prompts.length + data.full.replies.length, 0);
      c.v = data.v;
      return;
    }
    if (typeof data !== "number") {
      assert(data.full || data.b === c.v, "delta base mismatch");
      c.prompts = absorb(c.prompts, data.full?.prompts ?? data.p);
      c.replies = absorb(c.replies, data.full?.replies ?? data.r);
      c.v = data.v;
    }
    if (c.ask) {
      const receipts = [];
      for (const r of c.replies) {
        assert.equal(r.p, c.p, "foreign reply");
        decoded.add(r.id);
        if (!visible.has(r.p)) visible.set(r.p, clock());
        if (
          !viewed.has(r.id) &&
          answers.get(r.id) === r.p &&
          clock() - posted.get(c.p) >= 3000
        )
          receipts.push(r.id);
      }
      for (let i = 0; i < receipts.length; i += 12) {
        const [r, ...also] = receipts.slice(i, i + 12);
        assert(
          (await send(c, "viewed", also.length ? { r, also } : { r })).ok,
          "receipt",
        );
        for (const id of [r, ...also]) viewed.add(id);
      }
    } else if (c.prompts.length) {
      for (const p of c.prompts)
        if (!delivered.has(p.id)) delivered.set(p.id, clock());
      if (c.replied && waves === 1) return;
      c.replied ??= new Set();
      const p = c.prompts.find((x) => !c.replied.has(x.id))?.id;
      if (!p) return;
      c.replied.add(p);
      const r = await send(c, "reply", {
        p,
        body: "おすすめです " + c.i,
        ask: 0,
      });
      assert(r.id && !answers.has(r.id), "duplicate reply");
      answers.set(r.id, p);
      if (!reply.has(p)) reply.set(p, clock());
    }
  }
  // One outstanding operation per actor. Set independent deadlines from the
  // last real read, including during ramp-up. Never postpone dirty reads.
  function plan(c) {
    clearTimeout(c.timer);
    if (c.busy || stage === "stop") return;
    const due = Math.max(
      c.grant,
      c.checked + (c.p && !visible.has(c.p) ? 2000 : 5000),
    );
    if (c.post || c.dirty) return act(c).catch(fail);
    if (stage === "drain") return;
    c.timer = setTimeout(
      () => {
        if (clock() < due || c.grant > due) return plan(c);
        const delayMs = clock() - due;
        record(lag, delayMs);
        if (stage === "active") record(activeLag, delayMs);
        act(c).catch(fail);
      },
      Math.max(0, Math.ceil(due - clock())),
    );
  }
  async function act(c) {
    assert(!c.busy, "double dispatch");
    active++;
    c.busy = true;
    if (c.post) {
      const at = c.post;
      c.post = 0;
      const p = await send(c, "prompt", {
        body: "おすすめの本は？ " + c.i,
        lang: "ja",
        context: [],
        tag: "books",
        kind: "adaptive",
        n: 3,
        priority: 0,
        bounty: 0,
        days: 1,
        fee: 0,
      });
      assert(p.id && !posted.has(p.id), "duplicate post");
      posted.set(p.id, at);
      c.p = p.id;
    } else {
      c.dirty = false;
      await read(c);
    }
    c.busy = false;
    active--;
    plan(c);
  }
  async function connect(i) {
    const ws = new WebSocket(url, {
      origin,
      headers: control ? {} : { Cookie: "__Host-ne3xs=" + actors[i].token },
      perMessageDeflate: false,
      handshakeTimeout: 15000,
    });
    const c = (clients[i] = {
      ws,
      i,
      v: 0,
      ask: i < questions,
      prompts: [],
      replies: [],
      busy: true,
    });
    ws.on("error", (e) =>
      fail(Error("socket " + (e.code ?? e.message.slice(0, 80)))),
    );
    ws.on("close", (code) => {
      if (stage !== "stop") {
        m.closed++;
        fail(Error("unexpected close " + code));
      }
    });
    ws.on("message", (data) => {
      try {
        if (stage === "stop") return;
        const now = clock();
        m.bytesIn += data.length;
        const [id, status, body] = JSON.parse(data);
        if (id === "local") {
          m.local++;
          return;
        }
        if (id === "quiet") {
          if (
            c.key &&
            status === c.key &&
            !c.dirty &&
            Number.isSafeInteger(body) &&
            body > 5000 &&
            body <= (probe === 2 ? 28000 : 20000) &&
            c.issued + body > now
          ) {
            c.grant = c.issued + body;
            m.proofs++;
            evidence(c, now);
          }
          return;
        }
        if (id === "dirty") {
          m.dirty++;
          c.dirty = true;
          c.key = c.grant = 0;
          plan(c);
          return;
        }
        const pending = c.pending;
        assert.equal(id, pending?.id, "unexpected frame");
        clearTimeout(pending.timer);
        c.pending = null;
        if (status !== 200)
          return pending.reject(Error(["frame",pending.operation,status,body?.error,body?.limitReason].filter(Boolean).join(" ")));
        m.acked++;
        record(frame, now - c.issued);
        if (stage === "active") record(activeFrame, now - c.issued);
        pending.resolve(body);
      } catch (e) {
        fail(e);
      }
    });
    await new Promise((resolve) => ws.once("open", resolve));
    m.connected++;
    await read(c);
    m.ready++;
    c.busy = false;
    plan(c);
  }
  async function run() {
    for (let i = 0; i < users; i += batch)
      await Promise.all(
        Array.from({ length: Math.min(batch, users - i) }, (_, j) =>
          connect(i + j),
        ),
      );
    stage = "active";
    start = clock();
    m.registrationMs = round(start - began);
    m.registrationAcks = m.acked;
    if (!control) {
      const initial = questions - waves + 1;
      for (let w = 0; w < waves; w++) {
        const due = start + (w * seconds * 1000) / waves;
        if (w) await delay(Math.max(0, due - clock()));
        for (const c of w
          ? [clients[initial + w - 1]]
          : clients.slice(0, initial)) {
          c.post = due;
          plan(c);
        }
      }
    }
    await delay(Math.max(0, start + seconds * 1000 - clock()));
    stage = "drain";
    for (const c of clients) clearTimeout(c.timer);
    while (active) await delay(5);
    assert.equal(m.sent, m.acked);
    assert(
      clients.every((c) => c.ws.readyState === WebSocket.OPEN),
      "closed socket",
    );
    if (!control) {
      assert.equal(posted.size, questions);
      assert.deepEqual(
        decoded,
        new Set(answers.keys()),
        "visible vs committed replies",
      );
      assert.deepEqual(viewed, decoded, "receipts vs decoded replies");
      assert.equal(visible.size, questions, "unanswered posts");
    }
  }
  function summarize(map) {
    const h = createHistogram();
    for (const [p, t] of map) if (posted.has(p)) record(h, t - posted.get(p));
    return stats(h);
  }
  let reason;
  try {
    await Promise.race([run(), failed]);
  } catch (e) {
    reason = e.message.slice(0, 180);
    console.error(e.stack?.slice(0, 350));
  }
  // Latency histograms contain completed operations only. Preserve the age
  // of outstanding frames and quiet clients at the same terminal instant,
  // including clients still waiting when the first deadline was missed.
  const terminal = clock();
  const cpu = process.cpuUsage();
  let pendingFrames = 0, oldestPending = 0, oldestRead = 0, oldestEvidence = 0;
  for (const c of clients) {
    if (c.pending) {
      pendingFrames++;
      oldestPending = Math.max(oldestPending, terminal - c.issued);
    }
    if (c.checked) oldestRead = Math.max(oldestRead, terminal - c.checked);
    if (c.evidence)
      oldestEvidence = Math.max(oldestEvidence, terminal - c.evidence);
  }
  const result = {
    status: reason ? "failed" : "ok",
    stage,
    reason,
    timedOutKey,
    driverCpuMs: round((cpu.user + cpu.system) / 1000),
    driverRssKiB: Math.round(process.memoryUsage().rss / 1024),
    driverLoopMs: stats(eventLoop, 1e6),
    metrics: {
      ...m,
      activeMs: start ? round(terminal - start) : 0,
      unackedFrames: m.sent - m.acked,
      pendingFrames,
      oldestPendingMs: pendingFrames ? round(oldestPending) : null,
      maxReadAgeMs: m.ready ? round(oldestRead) : null,
      maxEvidenceAgeMs: m.ready ? round(oldestEvidence) : null,
      frameMs: stats(frame),
      activeFrameMs: stats(activeFrame),
      periodicLaunchLagMs: stats(lag),
      activePeriodicLaunchLagMs: stats(activeLag),
      posted: posted.size,
      answers: answers.size,
      decoded: decoded.size,
      viewed: viewed.size,
      unanswered: posted.size - visible.size,
      firstDeliveryMs: summarize(delivered),
      firstReplyMs: summarize(reply),
      firstVisibleMs: summarize(visible),
    },
  };
  stage = "stop";
  for (const c of clients) {
    clearTimeout(c.timer);
    clearTimeout(c.pending?.timer);
  }
  // Emit the driver counters independently in case the coordinator or
  // the worker stops responding before the terminal audit can finish.
  console.error("tcp driver", JSON.stringify(result));
  // Leave sockets open for the coordinator's terminal Worker and EMP audit.
  process.send(result);
}
if (process.send) process.once("message", driver);
else await coordinate();
