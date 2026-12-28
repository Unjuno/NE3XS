// node tests/qa/pair-scale.mjs . 1000x52  (after npm run build)
// One workerd request holds both ends of real in-memory WebSocketPairs. This
// excludes network and cross-request isolation. Use live-scale for those.
// Initial registration is bounded. A fixture-only presence refresh before
// dispatch is the default. ACTIVE_SYNC=1 disables fixture refreshes and
// sends one authenticated sync from every client before the posting burst.
// ACTIVE_ROUNDS=3 repeats that phase. POST_SYNC=1 also reads every socket
// once after replies have been reconciled while the threads remain open.
import { prepare, audit } from "./scale.mjs";
import { checkpoint } from "./schema.mjs";
import { database } from "../db.mjs";
import { Miniflare, Log, LogLevel } from "miniflare";
import { globSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import assert from "node:assert/strict";

const [users, questions] = (process.argv[3] ?? "1000x52")
  .split("x")
  .map(Number);
const activeRounds = Number(
  process.env.ACTIVE_ROUNDS ?? (process.env.ACTIVE_SYNC === "1" ? 1 : 0),
);
const postSync = process.env.POST_SYNC === "1";
assert(
  Number.isSafeInteger(activeRounds) && activeRounds >= 0 && activeRounds <= 10,
);
assert(!postSync || activeRounds > 0);
const batch = Number(process.env.CONNECT_BATCH ?? 128),
  quietMs = Number(process.env.QUIET_MS ?? (users >= 2048 ? 1200 : 500));
const timeout = Number(process.env.TIMEOUT_SECONDS ?? 900);
assert(
  [users, questions, batch, quietMs, timeout].every(
    (x) => Number.isSafeInteger(x) && x > 0,
  ),
);
assert(users > questions && batch <= 128);
const info = {
  users,
  questions,
  batch,
  activeRounds,
  postSync,
  quietMs,
  timeout,
  node: process.version,
  cpu: cpus()[0].model,
  scope:
    "single workerd request, compiled Worker, in-memory WebSocketPair, local D1; no TCP, isolation, browser or human delay",
};

// This function runs only in the QA wrapper and never calls network fetch.
async function exercise(worker, req, env, ctx) {
  const { actors, questions, batch, quietMs, activeRounds, postSync } =
    await req.json();
  const m = {
    held: 0,
    ready: 0,
    subscribed: 0,
    dirty: 0,
    read: 0,
    sent: 0,
    acked: 0,
    closed: 0,
  };
  const uuid = () => crypto.randomUUID(),
    delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const check = (condition, message) => {
    if (!condition) throw Error(message);
  };
  const tally = () => ({
    statements: 0,
    rowsRead: 0,
    rowsWritten: 0,
    missing: 0,
  });
  let d1 = (m.registrationD1 = tally());
  const bindings = {
    DB: env.DB,
    BUCKET: env.BUCKET,
    NE3XS_TEST_OBSERVER(channel, r, w) {
      if (!Number.isFinite(r) || !Number.isFinite(w)) d1.missing++;
      else {
        d1.statements++;
        d1.rowsRead += r;
        d1.rowsWritten += w;
      }
    },
  };
  const origin = "https://example.org";
  const headers = (token) => ({
    Origin: origin,
    Cookie: "__Host-ne3xs=" + token,
  });
  const clients = [],
    firstReply = new Map(),
    firstVisible = new Map(),
    firstDelivery = new Map(),
    answers = new Map(),
    visible = new Set();
  let stage = "registration",
    seq = 0,
    active = 0,
    last = 0,
    start = 0,
    fail;
  const failed = new Promise((_, reject) => {
    fail = reject;
  });
  const elapsed = () => Date.now() - start;
  function send(c, route, payload) {
    check(!c.pending, "overlap");
    m.sent++;
    const id = ++seq;
    return new Promise((resolve, reject) => {
      c.pending = { id, resolve, reject };
      c.socket.send(
        JSON.stringify(
          payload
            ? [id, route, JSON.stringify(payload), uuid(), 1]
            : [id, route, c.v],
        ),
      );
    });
  }
  // Keep only prompt/answer IDs. Compact prompt patches preserve IDs.
  function apply(rows, changes) {
    if (!changes) return rows;
    return changes.map((x) => {
      if (typeof x === "object" && !Array.isArray(x))
        return { id: x.id, p: x.p };
      const row = rows?.[Array.isArray(x) ? x[0] : x];
      check(row, "missing delta row");
      return row;
    });
  }
  async function read(c) {
    const frame = await send(c, c.p ? "sync/events?cursor=0&wait=" + c.p : 0);
    if (!c.v) {
      check(
        frame.full?.mode === (c.i < questions ? "ask" : "answer") &&
          frame.full.prompts.length === 0 &&
          frame.full.replies.length === 0,
        "invalid initial state",
      );
      c.v = frame.v;
      return;
    }
    if (typeof frame === "number") return;
    check(frame.full || frame.b === c.v, "delta base");
    c.prompts = apply(c.prompts, frame.full?.prompts ?? frame.p);
    c.replies = apply(c.replies, frame.full?.replies ?? frame.r);
    c.v = frame.v;
  }
  async function react(c) {
    if (c.busy || c.pending || stage !== "burst" || !c.queued) return;
    c.busy = true;
    active++;
    try {
      while (c.queued) {
        c.queued = false;
        m.read++;
        await read(c);
        if (c.i < questions) {
          for (const r of c.replies ?? []) {
            check(r.p === c.p, "foreign reply");
            visible.add(r.id);
            if (!firstVisible.has(r.p)) firstVisible.set(r.p, elapsed());
          }
        } else if (c.prompts?.length && !c.replied) {
          c.replied = true;
          for (const p of c.prompts)
            if (!firstDelivery.has(p.id)) firstDelivery.set(p.id, elapsed());
          const p = c.prompts[0].id;
          const reply = await send(c, "reply", {
            p,
            body: "おすすめです " + c.i,
            ask: 0,
          });
          check(reply.id && !answers.has(reply.id), "duplicate reply");
          answers.set(reply.id, p);
          if (!firstReply.has(p)) firstReply.set(p, elapsed());
        }
      }
    } finally {
      active--;
      c.busy = false;
      last = Date.now();
    }
  }
  function incoming(e) {
    try {
      const c = this.client;
      const [id, status, body] = JSON.parse(e.data);
      if (id === "local") {
        m.subscribed++;
        return;
      }
      if (id === "dirty") {
        if (stage !== "burst") return;
        c.queued = true;
        c.notified = true;
        m.dirty++;
        last = Date.now();
        react(c).catch(fail);
        return;
      }
      check(id === c.pending?.id, "unexpected frame " + id);
      const pending = c.pending;
      c.pending = null;
      if (status === 200) {
        m.acked++;
        pending.resolve(body);
      } else
        pending.reject(
          Error("actor=" + c.i + " status=" + status + " " + body?.error),
        );
    } catch (e) {
      fail(e);
    }
  }
  function closed() {
    m.closed++;
    fail(Error("socket closed during " + stage));
  }
  async function connect(i) {
    const res = await worker.fetch(
      new Request(origin + "/api/live?q=1", {
        headers: {
          ...headers(actors[i][1]),
          Upgrade: "websocket",
          Connection: "Upgrade",
        },
      }),
      bindings,
      ctx,
    );
    check(res.status === 101, "upgrade " + res.status);
    const socket = res.webSocket;
    const c = { i, socket, v: 0, pending: null };
    clients[i] = socket.client = c;
    socket.accept();
    socket.addEventListener("message", incoming);
    socket.addEventListener("close", closed);
    socket.addEventListener("error", closed);
    m.held++;
    await read(c);
    m.ready++;
  }
  function summary(map) {
    const v = [...map.values()].sort((a, b) => a - b),
      n = v.length;
    return !n
      ? null
      : {
          min: v[0],
          p50: (v[Math.floor((n - 1) / 2)] + v[Math.floor(n / 2)]) / 2,
          p95: v[Math.ceil(n * 0.95) - 1],
          max: v[n - 1],
        };
  }
  async function run() {
    const t = Date.now();
    const gc = env.DB.prepare(
      "insert or replace into config values('gc',unixepoch()+3600)",
    );
    await gc.run();
    const touch = env.DB.prepare(
      "update users set seen=unixepoch() where id in (select value from json_each(?))",
    );
    for (let i = 0; i < actors.length; i += batch) {
      const part = actors.slice(i, i + batch);
      // Refresh this cohort in the fixture so long registration does not launch
      // thousands of synthetic catch-up sweeps. Excluded from application counters.
      if (!activeRounds)
        await touch.bind(JSON.stringify(part.map(([id]) => id))).run();
      await Promise.all(part.map((_, j) => connect(i + j)));
      if (Math.floor(i / 5000) !== Math.floor(m.ready / 5000))
        console.warn("pairs ready", m.ready, Date.now() - t);
    }
    m.registrationMs = Date.now() - t;
    check(
      m.ready === actors.length && d1.statements > 0 && !d1.missing,
      "registration counters",
    );
    m.open = clients.reduce((n, c) => n + Number(c.socket.readyState === 1), 0);
    check(m.open === actors.length, "socket count");
    async function round() {
      d1 = tally();
      const from = Date.now(),
        prior = m.acked;
      for (let i = 0; i < clients.length; i += batch)
        await Promise.all(clients.slice(i, i + batch).map(read));
      const ms = Date.now() - from,
        acks = m.acked - prior;
      check(acks === actors.length && !d1.missing, "active sync");
      const { recentResponders, recent } = await env.DB.prepare(
        "select sum(mode='answer') recentResponders,count(*) recent from users where active=1 and seen>=unixepoch()-45",
      ).first();
      console.warn(stage, "confirmed", acks, ms, recent);
      return { ms, acks, recent, recentResponders, d1 };
    }
    if (activeRounds) {
      stage = "active";
      m.rounds = [];
      for (let i = 0; i < activeRounds; i++) m.rounds.push(await round());
    } else {
      await env.DB.batch([
        gc,
        env.DB.prepare("update users set seen=unixepoch()"),
      ]);
    }
    const askers = clients.slice(0, questions);
    stage = "burst";
    d1 = m.burstD1 = tally();
    start = last = Date.now();
    await Promise.all(
      askers.map(async (c) => {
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
        check(p.id, "invalid prompt");
        c.p = p.id;
        if (c.queued) react(c).catch(fail);
      }),
    );
    m.routedMs = elapsed();
    last = Date.now();
    while (active || Date.now() - last < quietMs) await delay(10);
    m.burstMs = last - start;
    stage = "reconcile";
    check(d1.statements > 0 && !d1.missing, "burst counters");
    const counts = new Map(askers.map((c) => [c.p, 0]));
    for (const p of answers.values()) {
      check(counts.has(p), "unknown question");
      counts.set(p, counts.get(p) + 1);
    }
    const histogram = {};
    for (const n of counts.values()) histogram[n] = (histogram[n] ?? 0) + 1;
    const mean = answers.size / questions;
    const cv = mean
      ? Math.sqrt(
          [...counts.values()].reduce((s, n) => s + (n - mean) ** 2, 0) /
            questions,
        ) / mean
      : null;
    const assigned = new Set(
      (
        await env.DB.prepare(
          "select distinct u from assignments where skip=0",
        ).all()
      ).results.map((row) => row.u),
    );
    m.assigned = 0;
    m.missedRecipients = 0;
    for (let i = questions; i < clients.length; i++)
      if (assigned.has(actors[i][0])) {
        m.assigned++;
        if (!clients[i].notified) m.missedRecipients++;
      }
    Object.assign(m, {
      answers: answers.size,
      visible: visible.size,
      unanswered: questions - firstReply.size,
      unansweredRate: (questions - firstReply.size) / questions,
      answersPerQuestion: { histogram, mean, cv },
      firstDeliveryMs: summary(firstDelivery),
      firstReplyMs: summary(firstReply),
      firstVisibleMs: summary(firstVisible),
      answeredWithin1s: [...firstReply.values()].filter((t) => t <= 1000)
        .length,
      visibleWithin1s: [...firstVisible.values()].filter((t) => t <= 1000)
        .length,
      missedAskers: askers.filter((c) => firstReply.has(c.p) && !c.notified)
        .length,
      missedVisible: [...answers.keys()].filter((id) => !visible.has(id))
        .length,
    });
    d1 = m.reconcileD1 = tally();
    const received = new Set();
    await Promise.all(
      askers.map(async (c) => {
        await read(c);
        const replies = c.replies ?? [];
        for (const r of replies) {
          check(
            r.p === c.p && answers.get(r.id) === c.p && !received.has(r.id),
            "invalid answer",
          );
          received.add(r.id);
        }
        for (let i = 0; i < replies.length; i += 12) {
          const [r, ...also] = replies.slice(i, i + 12).map((x) => x.id);
          const res = await worker.fetch(
            new Request(origin + "/api/viewed", {
              method: "POST",
              headers: {
                ...headers(actors[c.i][1]),
                "Content-Type": "application/json",
                "Idempotency-Key": uuid(),
                "X-NE3XS-Client": "1",
                "X-NE3XS-UI": "simple",
              },
              body: JSON.stringify(also.length ? { r, also } : { r }),
            }),
            bindings,
            ctx,
          );
          await res.text();
          check(res.status === 200, "view " + res.status);
        }
      }),
    );
    check(received.size === answers.size, "missing replies");
    check(!d1.missing, "reconciliation counters");
    if (postSync) {
      stage = "postSync";
      m.postSync = await round();
    }
    check(!m.closed && m.sent === m.acked && !d1.missing, "final frame audit");
    m.openAtEnd = clients.reduce(
      (n, c) => n + Number(c.socket.readyState === 1),
      0,
    );
    check(m.openAtEnd === actors.length, "lost connections");
    stage = "complete";
    return m.unanswered ||
      m.missedRecipients ||
      m.missedAskers ||
      m.missedVisible
      ? "incomplete"
      : "ok";
  }
  try {
    const status = await Promise.race([run(), failed]);
    return Response.json({ status, stage, metrics: m });
  } catch (e) {
    return Response.json({
      status: "failed",
      stage,
      metrics: m,
      reason: e.message.slice(0, 240),
    });
  }
}

const entry =
  'import worker from "./index.js";export default{fetch(req,env,ctx){return (' +
  exercise.toString() +
  ")(worker,req,env,ctx)}};";
const cfg = JSON.parse(readFileSync("dist/server/wrangler.json"));
const mf = new Miniflare({
  host: "127.0.0.1",
  log: new Log(LogLevel.ERROR),
  handleRuntimeStdio(stdout, stderr) {
    stdout.pipe(process.stderr, { end: false });
    stderr.pipe(process.stderr, { end: false });
  },
  modulesRoot: "dist/server",
  modules: [
    { type: "ESModule", path: "dist/server/qa-pair.js", contents: entry },
    ...globSync("dist/server/**/*.js").map((path) => ({
      type: "ESModule",
      path,
    })),
  ],
  compatibilityDate: cfg.compatibility_date,
  compatibilityFlags: cfg.compatibility_flags,
  d1Databases: ["DB"],
  r2Buckets: ["BUCKET"],
});
async function seed(db) {
  const raw = database(null, checkpoint).raw;
  try {
    const defs = raw
      .prepare(
        "select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by case type when 'table' then 0 when 'index' then 1 when 'view' then 2 else 3 end,rowid",
      )
      .all();
    await db.batch(defs.map((row) => db.prepare(row.sql)));
    for (const { k, v } of raw.prepare("select k,v from config").all())
      await db.prepare("insert into config values(?,?)").bind(k, v).run();
  } finally {
    raw.close();
  }
  return prepare(db);
}
const start = performance.now();
const report = (result) =>
  console.log(
    JSON.stringify({
      ...info,
      ...result,
      elapsedMs: Math.round(performance.now() - start),
    }),
  );
const timer = setTimeout(() => {
  report({ status: "timeout" });
  process.exit(1);
}, timeout * 1000);
try {
  const db = await mf.getD1Database("DB");
  const actors = (await seed(db)).map(({ u, token }) => [u, token]);
  const res = await mf.dispatchFetch("http://localhost/__qa/pairs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      actors,
      questions,
      batch,
      quietMs,
      activeRounds,
      postSync,
    }),
  });
  assert.equal(res.status, 200, "worker status " + res.status);
  const result = await res.json();
  if (result.stage === "complete") {
    const emp = await audit(db);
    result.emp = emp;
    assert.equal(emp.prompts, questions);
    assert.equal(emp.answers, result.metrics.answers);
    assert.equal(emp.rewards, emp.distinctRewards);
    assert.equal(emp.wallets, emp.rewards * 1e6);
    assert.equal(emp.wrongRecipient + emp.wrongPayout + emp.mismatches, 0);
    assert.equal(emp.net ?? 0, 0);
    assert(emp.low >= 0);
  }
  report(result);
  if (result.status !== "ok") process.exitCode = 1;
} catch (e) {
  report({ status: "failed", reason: e.message.slice(0, 200) });
  console.error(e.stack?.slice(0, 500));
  process.exitCode = 1;
} finally {
  await mf.dispose();
  clearTimeout(timer);
}
