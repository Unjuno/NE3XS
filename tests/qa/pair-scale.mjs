// node tests/qa/pair-scale.mjs . 1000x52  (after npm run build)
// One workerd request holds both ends of real in-memory WebSocketPairs. This
// excludes network and cross-request isolation. Use live-scale for those.
// Initial registration is bounded. A fixture-only presence refresh before
// dispatch is the default. ACTIVE_SYNC=1 disables fixture refreshes and
// sends one authenticated sync from every client before the posting burst.
// ACTIVE_ROUNDS=3 repeats that phase. POST_SYNC=1 also reads every socket
// once after replies have been reconciled while the threads remain open.
// SOCKET_VIEWS=1 sends view receipts on the authenticated socket.
// SOAK_SECONDS=86400 CADENCE_MS=5000 ACTIVE_BATCH=128 node tests/qa/pair-scale.mjs . 100000x104
// A wall-clock soak runs paced reads BEFORE the single posting burst. Each
// round waits for all replies. A slow round never starts a catch-up storm.
// MIXED=1 SOAK_SECONDS=10 SOCKET_VIEWS=1 node tests/qa/pair-scale.mjs . 1000x8
// MIXED starts a single posting burst at the beginning of the first timed
// round. Periodic sync, dirty notifications and commands share each socket.
// PIPELINE=4 permits at most four independent cohorts in flight per round.
// PRIOR_HITS=200000 preloads the current monthly meter (e.g. two HTTP
// hits per signed-in cold launch). It does not generate HTTP traffic.
// REAL_KEYS=1 seeds a synthetic credential row per actor, without WebAuthn.
import { prepare, audit } from "./scale.mjs";
import { checkpoint } from "./schema.mjs";
import { database } from "../db.mjs";
import { Miniflare, Log, LogLevel } from "miniflare";
import { globSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";

const [users, questions] = (process.argv[3] ?? "1000x52")
  .split("x")
  .map(Number);
const activeRounds = Number(
  process.env.ACTIVE_ROUNDS ?? (process.env.ACTIVE_SYNC === "1" ? 1 : 0),
);
const socketViews = process.env.SOCKET_VIEWS === "1";
const postSync = process.env.POST_SYNC === "1";
assert(
  Number.isSafeInteger(activeRounds) && activeRounds >= 0 && activeRounds <= 10,
);
const soakSeconds = Number(process.env.SOAK_SECONDS ?? 0);
const pipeline = Number(process.env.PIPELINE ?? 1);
assert(Number.isSafeInteger(pipeline) && pipeline >= 1 && pipeline <= 8);
const mixed = process.env.MIXED === "1";
const priorHits = Number(process.env.PRIOR_HITS ?? 0);
assert(Number.isSafeInteger(priorHits) && priorHits >= 0);
const realKeys = process.env.REAL_KEYS === "1";
assert(!mixed || soakSeconds > 0, "MIXED=1 requires SOAK_SECONDS>0");
assert(Number.isSafeInteger(soakSeconds) && soakSeconds >= 0);
assert(!postSync || activeRounds > 0 || soakSeconds > 0);
const batch = Number(process.env.CONNECT_BATCH ?? 128),
  activeBatch = Number(process.env.ACTIVE_BATCH ?? batch),
  cadenceMs = Number(process.env.CADENCE_MS ?? 5000),
  quietMs = Number(process.env.QUIET_MS ?? (users >= 2048 ? 1200 : 500));
const timeout = Number(process.env.TIMEOUT_SECONDS ?? soakSeconds + 900);
assert(
  [users, questions, batch, activeBatch, cadenceMs, quietMs, timeout].every(
    (x) => Number.isSafeInteger(x) && x > 0,
  ),
);
assert(users > questions && batch <= 128);
assert(!process.env.ACTIVE_BATCH || (activeBatch >= 128 && activeBatch <= 512));
assert(timeout > soakSeconds && timeout * 1000 <= 2147483647);
assert(cadenceMs <= 2147483647);
const info = {
  users,
  realKeys,
  priorHits,
  questions,
  batch,
  activeBatch,
  pipeline,
  soakSeconds,
  mixed,
  cadenceMs,
  activeRounds,
  socketViews,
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
  const {
    actors,
    questions,
    batch,
    activeBatch,
    pipeline,
    soakSeconds,
    mixed,
    cadenceMs,
    quietMs,
    activeRounds,
    socketViews,
    postSync,
  } = await req.json();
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
  const collecting = () => stage === "burst" || (mixed && stage === "soak");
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
      const pressure = frame.full.pressure;
      m.initialPressure ??= {};
      m.initialPressure[pressure] = (m.initialPressure[pressure] || 0) + 1;
      c.v = frame.v;
      return;
    }
    if (typeof frame === "number") return;
    check(frame.full || frame.b === c.v, "delta base");
    c.prompts = apply(c.prompts, frame.full?.prompts ?? frame.p);
    c.replies = apply(c.replies, frame.full?.replies ?? frame.r);
    c.v = frame.v;
  }
  // Process all frames in the mixed interval, including a scheduled read
  // that races ahead of a hint. Do not count a catch-up read as a hint.
  async function observe(c) {
    if (c.i < questions) {
      for (const r of c.replies ?? []) {
        check(r.p === c.p, "foreign reply");
        if (!visible.has(r.id)) last = Date.now();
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
      last = Date.now();
      answers.set(reply.id, p);
      if (!firstReply.has(p)) firstReply.set(p, elapsed());
    }
  }
  function release(c) {
    if (c.resume) {
      // Transfer ownership without exposing a transient idle slot to a hint.
      const resume = c.resume;
      c.resume = null;
      return resume();
    }
    c.busy = false;
    if (c.queued) react(c).catch(fail);
  }
  async function scheduled(c, counts) {
    // Only one round runs at a time. Queue exactly one periodic read behind
    // any ongoing command or notification. It still needs its own ACK.
    if (c.busy) {
      counts.deferred++;
      await new Promise((resolve) => {
        c.resume = resolve;
      });
    }
    c.busy = true;
    try {
      if (m.routedMs === undefined) counts.startsDuringPosts++;
      await read(c);
      counts.acks++;
      if (m.routedMs === undefined) counts.acksDuringPosts++;
      if (c.i < questions || (!c.replied && c.prompts?.length))
        await observe(c);
    } finally {
      release(c);
    }
  }
  async function react(c) {
    if (c.busy || c.pending || !collecting() || !c.queued) return;
    c.busy = true;
    active++;
    try {
      while (c.queued) {
        c.queued = false;
        m.read++;
        await read(c);
        await observe(c);
      }
    } finally {
      active--;
      release(c);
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
        if (!collecting()) return;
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
    if (!soakSeconds) await gc.run();
    const touch = env.DB.prepare(
      "update users set seen=unixepoch() where id in (select value from json_each(?))",
    );
    for (let i = 0; i < actors.length; i += batch) {
      const part = actors.slice(i, i + batch);
      // Refresh this cohort in the fixture so long registration does not launch
      // thousands of synthetic catch-up sweeps. Excluded from application counters.
      if (!activeRounds && !soakSeconds)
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
    const askers = clients.slice(0, questions);
    async function post() {
      start = last = Date.now();
      await Promise.all(
        askers.map(async (c) => {
          c.busy = true;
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
          release(c);
        }),
      );
      m.routedMs = elapsed();
      last = Date.now();
    }
    let posting;
    // Responders start polling immediately while askers are posting.
    // Rotate only the iteration order, never the set of active clients.
    const rotated = mixed ? clients.slice(questions).concat(askers) : clients;
    async function round(period = 0) {
      const overlap = mixed && period > 0;
      if (!overlap) d1 = tally();
      const before = { ...d1 };
      const counts = {
        acks: 0,
        deferred: 0,
        startsDuringPosts: 0,
        acksDuringPosts: 0,
      };
      let busyMs = 0,
        maxLaunchLagMs = 0;
      const from = Date.now(),
        prior = m.acked;
      const pending = new Set();
      for (let i = 0; i < clients.length; i += activeBatch) {
        if (pending.size >= pipeline) await Promise.race(pending);
        // Space cohorts evenly without delaying already-late batches.
        const due = from + Math.floor((period * i) / clients.length);
        const wait = due - Date.now();
        if (wait > 0) await delay(wait);
        const launched = Date.now();
        maxLaunchLagMs = Math.max(maxLaunchLagMs, launched - due);
        // Count the sum of cohort durations (can exceed wall time).
        // Never skip a client or start its next round before its ACK.
        const batchDone = Promise.all(
          overlap
            ? rotated.slice(i, i + activeBatch).map((c) => scheduled(c, counts))
            : clients.slice(i, i + activeBatch).map(read),
        ).then(() => {
          busyMs += Date.now() - launched;
          pending.delete(batchDone);
        });
        pending.add(batchDone);
        batchDone.catch(fail);
      }
      await Promise.all(pending);
      const ms = Date.now() - from,
        acks = overlap ? counts.acks : m.acked - prior;
      check(acks === actors.length && !d1.missing, "active sync");
      const sample = await env.DB.prepare(
        "select coalesce(sum(mode='answer'),0) recentResponders,count(*) recent from users where active=1 and seen>=unixepoch()-45",
      ).all();
      const { recentResponders, recent } = sample.results[0];
      const sizeAfterBytes = sample.meta?.size_after;
      check(Number.isFinite(sizeAfterBytes), "missing D1 size");
      if (!period) console.warn(stage, "confirmed", acks, ms, recent);
      const measured = tally();
      for (const k of Object.keys(measured)) measured[k] = d1[k] - before[k];
      return {
        ms,
        busyMs,
        maxLaunchLagMs,
        acks,
        recent,
        recentResponders,
        sizeAfterBytes,
        ...(overlap ? counts : {}),
        d1: measured,
      };
    }
    if (activeRounds || soakSeconds) {
      stage = "active";
      m.rounds = [];
      for (let i = 0; i < activeRounds; i++) m.rounds.push(await round());
      if (soakSeconds) {
        stage = "soak";
        const began = Date.now(),
          end = began + soakSeconds * 1000,
          times = [];
        const stats = (m.soak = {
          targetRounds: Math.ceil((soakSeconds * 1000) / cadenceMs),
          rounds: 0,
          lateRounds: 0,
          busyMs: 0,
          maxLaunchLagMs: 0,
          ...(mixed
            ? { deferred: 0, startsDuringPosts: 0, acksDuringPosts: 0 }
            : {}),
          acks: 0,
          minRecent: actors.length,
          minResponders: actors.length - questions,
          peakBytes: 0,
          d1: tally(),
        });
        if (mixed) {
          // Includes the gaps between rounds and the tail until quiet.
          // stats.d1 below is the timed subset, never add the two together.
          d1 = m.mixedD1 = tally();
          posting = post();
          posting.catch(fail);
        }
        let reportAfter = began + 60000;
        while (Date.now() < end) {
          const from = Date.now(),
            result = await round(cadenceMs);
          stats.first ??= result;
          stats.last = result;
          times.push(result.ms);
          stats.rounds++;
          stats.acks += result.acks;
          stats.busyMs += result.busyMs;
          stats.maxLaunchLagMs = Math.max(
            stats.maxLaunchLagMs,
            result.maxLaunchLagMs,
          );
          if (mixed) {
            stats.deferred += result.deferred;
            stats.startsDuringPosts += result.startsDuringPosts;
            stats.acksDuringPosts += result.acksDuringPosts;
          }
          if (result.ms > cadenceMs) stats.lateRounds++;
          stats.minRecent = Math.min(stats.minRecent, result.recent);
          stats.minResponders = Math.min(
            stats.minResponders,
            result.recentResponders,
          );
          stats.sizeAfterBytes = result.sizeAfterBytes;
          stats.peakBytes = Math.max(stats.peakBytes, result.sizeAfterBytes);
          for (const k of Object.keys(stats.d1)) stats.d1[k] += result.d1[k];
          stats.elapsedMs = Date.now() - began;
          if (Date.now() >= reportAfter) {
            console.warn("soak progress", JSON.stringify(stats));
            reportAfter = Date.now() + 60000;
          }
          const wait = Math.min(from + cadenceMs, end) - Date.now();
          if (wait > 0) await delay(wait);
        }
        stats.elapsedMs = Date.now() - began;
        stats.missedRounds = Math.max(0, stats.targetRounds - stats.rounds);
        stats.cadenceMet = !stats.lateRounds && !stats.missedRounds;
        stats.ms = summary(times);
        stats.syncPerSecond = (1000 * stats.acks) / stats.elapsedMs;
        if (mixed) {
          stats.d1 = { ...d1 };
          check(stats.startsDuringPosts > 0, "missed posting overlap");
        }
      }
    } else {
      await env.DB.batch([
        gc,
        env.DB.prepare("update users set seen=unixepoch()"),
      ]);
    }
    stage = "burst";
    if (mixed) {
      // Wait for slow commands and dirty notifications even if the
      // requested interval was shorter than the posting burst.
      await posting;
    } else {
      d1 = m.burstD1 = tally();
      await post();
    }
    while (active || Date.now() - last < quietMs) await delay(10);
    m.burstMs = last - start;
    stage = "reconcile";
    check(d1.statements > 0 && !d1.missing, "burst counters");
    if (mixed)
      check(
        clients.every((c) => !c.pending && !c.busy && !c.queued && !c.resume),
        "pending frames at reconciliation",
      );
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
    // Inspect only after the timed window. A post may have been assigned
    // to users who are themselves asking and never answer in this model.
    // No identifiers leave the fixture.
    if (firstReply.size !== questions) {
      const byRoot = await env.DB.prepare(
        `
        select h.id, count(i.u) slots,
          sum(case when u.mode='ask' then 1 else 0 end) asking,
          sum(case when u.mode='answer' then 1 else 0 end) answering,
          sum(case when u.mode='answer' and exists(
            select 1 from responses r where r.u=u.id and r.p<>h.id
          ) then 1 else 0 end) answeredOther
        from prompts h left join assignments i on i.p=h.id and i.skip=0
        left join users u on u.id=i.u
        where not exists(select 1 from responses r where r.p=h.id)
        group by h.id`,
      ).all();
      m.unansweredDetail = byRoot.results.map(({ id, ...counts }) => ({
        ...counts,
        seen: firstDelivery.has(id),
      }));
      check(
        m.unansweredDetail.length === questions - firstReply.size,
        "response tally",
      );
    }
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
          const receipt = also.length ? { r, also } : { r };
          if (socketViews) {
            check((await send(c, "viewed", receipt)).ok, "socket receipt");
            continue;
          }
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
              body: JSON.stringify(receipt),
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
    return (m.soak && m.soak.minRecent < actors.length) ||
      m.unanswered ||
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
    for (const output of [stdout, stderr]) {
      if (!soakSeconds) output.pipe(process.stderr, { end: false });
      else
        createInterface({ input: output }).on("line", (line) => {
          // Keep checkpoints and errors, avoid millions of per-sample logs.
          if (!/^NE3XS (sync|D1) /.test(line)) console.error(line);
        });
    }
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
  const actors = await prepare(db);
  if (priorHits)
    await db
      .prepare("insert into request_meter values(strftime('%Y-%m','now'),?)")
      .bind(priorHits)
      .run();
  if (realKeys) {
    // Run the real row triggers. The random public data is a size and
    // revision fixture only; the harness authenticates via test sessions.
    await db
      .prepare(
        "insert into keys(id,u,pub,counter) select lower(hex(randomblob(16))),id,hex(randomblob(80)),0 from users",
      )
      .run();
    const seeded = await db
      .prepare(
        "select count(*) n from users u join keys k on k.u=u.id where u.stream_rev=1",
      )
      .first();
    assert.equal(seeded.n, actors.length, "one synthetic credential per actor");
  }
  if (soakSeconds) {
    // Start cold, with the normal 30-day session lifetime. From the first
    // upgrade onwards all presence changes and GC are owned by the Worker.
    await db.batch([
      db.prepare("update sessions set expires=unixepoch()+2592000"),
      db.prepare("update users set seen=0"),
    ]);
  }
  return actors;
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
      activeBatch,
      pipeline,
      soakSeconds,
      mixed,
      cadenceMs,
      quietMs,
      activeRounds,
      socketViews,
      postSync,
    }),
  });
  assert.equal(res.status, 200, "worker status " + res.status);
  const result = await res.json();
  if (result.stage === "complete") {
    const emp = await audit(db);
    result.emp = emp;
    if (socketViews)
      assert.equal(emp.hits, users + priorHits, "only upgrades add hits");
    assert.equal(emp.prompts, questions);
    assert.equal(emp.answers, result.metrics.answers);
    assert.equal(emp.rewards, emp.distinctRewards);
    assert.equal(emp.wallets, emp.rewards * 1e6);
    assert.equal(emp.wrongRecipient + emp.wrongPayout + emp.mismatches, 0);
    assert.equal(emp.net ?? 0, 0);
    assert(emp.low >= 0);
  }
  report(result);
  if (result.status !== "ok" || result.metrics?.soak?.cadenceMet === false)
    process.exitCode = 1;
} catch (e) {
  report({ status: "failed", reason: e.message.slice(0, 200) });
  console.error(e.stack?.slice(0, 500));
  process.exitCode = 1;
} finally {
  await mf.dispose();
  clearTimeout(timer);
}
