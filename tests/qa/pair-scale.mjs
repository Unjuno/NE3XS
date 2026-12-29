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
// IDLE_PUSH=1 requests bounded background change checks. This drives real
// deadlines throughout registration and the entire measurement. Only
// received frames count. A proof never updates the DB presence timestamp.
// POST_WAVES=96 with IDLE_PUSH=1 and 199 askers sends 104 simultaneous
// posts and 95 individual follow-up posts at equal intervals by fresh
// accounts. Timings include waiting for the asker's previous read.
// REAL_KEYS=1 seeds a synthetic credential row per actor, without WebAuthn.
import { prepare, audit } from "./scale.mjs";
import { pairTiming } from "./pair-timing.mjs";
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
const idlePush = process.env.IDLE_PUSH === "1";
const probeVersion = Number(process.env.PROBE_VERSION ?? 2);
assert([1, 2].includes(probeVersion));
const profileWrites = process.env.PROFILE_WRITES === "1";
const postWaves = Number(process.env.POST_WAVES ?? 1);
assert(
  Number.isSafeInteger(postWaves) &&
    postWaves >= 1 &&
    postWaves <= questions &&
    (postWaves === 1 || (idlePush && soakSeconds >= postWaves * 5)),
);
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
assert(
  !idlePush ||
    (mixed &&
      !activeRounds &&
      socketViews &&
      cadenceMs === 5000 &&
      soakSeconds % 5 === 0),
);
const info = {
  users,
  realKeys,
  postWaves,
  spreadAccountAge: idlePush && soakSeconds >= 86400,
  priorHits,
  questions,
  batch,
  activeBatch,
  pipeline,
  soakSeconds,
  mixed,
  idlePush,
  probeVersion,
  profileWrites,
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
async function exercise(worker, data, env, ctx, makeTiming) {
  const frameTiming = makeTiming();
  const {
    actors,
    questions,
    batch,
    activeBatch,
    pipeline,
    soakSeconds,
    mixed,
    idlePush,
    probeVersion,
    profileWrites,
    postWaves,
    cadenceMs,
    quietMs,
    activeRounds,
    socketViews,
    postSync,
  } = data;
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
  // In the local fixture only, distinguish the recipient's own extra
  // invitation from a pushed assignment. Observe committed writes only,
  // without changing SQL, its result or what is delivered on the socket.
  // If the query shape changes, default to requiring a push notification.
  const pulled = new Set();
  const bindings = {
    DB: idlePush
      ? {
          batch: (stmts) => env.DB.batch(stmts),
          prepare(text) {
            const statement = env.DB.prepare(text);
            if (
              !text.startsWith(
                "insert or ignore into assignments select prompts.id,v.id,?,?,0",
              ) ||
              !text.endsWith("and prompts.id=?")
            )
              return statement;
            return {
              bind(...args) {
                const bound = statement.bind(...args);
                return {
                  async run() {
                    const result = await bound.run();
                    if (result.meta?.changes > 0)
                      pulled.add(args[2] + ":" + args.at(-1));
                    return result;
                  },
                };
              },
            };
          },
        }
      : env.DB,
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
  // Optional decomposition by initiating statement, including trigger
  // and index work. SQL, IDs and bind values never enter a report.
  if (profileWrites) {
    const base = bindings.DB, raw = new WeakMap();
    const writes = m.writeRows = {};
    const record = (result, category) => {
      const rows = result.meta?.rows_written;
      if (rows) writes[category] = (writes[category] || 0) + rows;
      return result;
    };
    function wrap(stmt, category) {
      const proxy = {
        bind: (...args) => wrap(stmt.bind(...args), category),
        all: async (...args) => record(await stmt.all(...args), category),
        run: async (...args) => record(await stmt.run(...args), category),
      };
      raw.set(proxy, { stmt, category });
      return proxy;
    }
    bindings.DB = {
      async batch(entries) {
        const parts = entries.map(x => raw.get(x));
        const results = await base.batch(parts.map(x => x.stmt));
        return results.map((r, i) => record(r, parts[i].category));
      },
      prepare(sql) {
        const kind = /^update users (?:not indexed )?set seen=/i.test(sql)
          ? "presence"
          : /^insert (?:or \w+ )?into limits/i.test(sql)
            ? "quota"
            : /^delete from limits/i.test(sql)
              ? "prune"
              : /^insert into request_meter/i.test(sql)
                ? "meter"
                : "other";
        return wrap(base.prepare(sql), kind);
      },
    };
  }
  const origin = "https://example.org";
  const headers = (token) => ({
    Origin: origin,
    Cookie: "__Host-ne3xs=" + token,
  });
  const clients = [],
    firstReply = new Map(),
    firstVisible = new Map(),
    firstOwnerRead = new Map(),
    firstDelivery = new Map(),
    submitted = new Map(),
    answers = new Map(),
    viewed = new Map(),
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
    if (idlePush) {
      c.probeKey = payload ? 0 : id;
      c.issued = Date.now();
      c.grant = 0;
    }
    return new Promise((resolve, reject) => {
      c.pending = { id, resolve, reject };
      if (idlePush && stage === "soak")
        c.pending.timingKey = payload ? route : c.p ? "ownerRead" : "sync";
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
    if (idlePush) {
      const t = Date.now();
      if (c.checked && stage === "soak") {
        m.soak.maxReadGapMs = Math.max(m.soak.maxReadGapMs, t - c.checked);
        m.soak.acks++;
      }
      // Estimate only when ordering already-due work. A read sent at
      // least 10 s after the previous ACK can renew an answering client
      // even if the following proofs are shortened or never arrive.
      // While reads are closer together, allow for reuse of a recent pulse.
      // Using the issue time avoids hiding a slow response in the estimate.
      const reuse = c.i < questions ? 15000 : 10000;
      c.estimatedPulse = !c.checked || c.issued - c.checked >= reuse
        ? c.issued
        : Math.max(c.estimatedPulse, c.issued - reuse);
      c.checked = t;
      evidence(c, t);
    }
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
        if (!firstVisible.has(r.p)) {
          firstVisible.set(r.p, elapsed());
          if (idlePush) firstOwnerRead.set(r.p, c.issued - start);
        }
      }
      // Confirm only replies actually decoded, while posts are still
      // accessible. A long run may expire them before the final audit.
      if (
        idlePush &&
        elapsed() - (submitted.get(c.p) ?? 0) >= 3000 &&
        c.replies?.length
      ) {
        const pending = c.replies.filter(
          (r) => !viewed.has(r.id) && answers.get(r.id) === c.p,
        );
        for (let i = 0; i < pending.length; i += 12) {
          const [r, ...also] = pending.slice(i, i + 12).map((x) => x.id);
          check(
            (await send(c, "viewed", also.length ? { r, also } : { r })).ok,
            "live receipt",
          );
          for (const id of [r, ...also]) viewed.set(id, c.p);
        }
      }
    } else if (c.prompts?.length) {
      c.delivered ??= new Set();
      for (const p of c.prompts) {
        c.delivered.add(p.id);
        if (!firstDelivery.has(p.id)) firstDelivery.set(p.id, elapsed());
      }
      // Preserve the original one-shot cohort. With repeated posts, the
      // same responder can answer a different prompt later in the day.
      if (c.replied && postWaves === 1) return;
      c.replied ??= new Set();
      const p = c.prompts.find((x) => !c.replied.has(x.id))?.id;
      if (!p) return;
      c.replied.add(p);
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
      if (!idlePush) counts.acks++;
      if (m.routedMs === undefined) counts.acksDuringPosts++;
      if (c.i < questions || c.prompts?.length) await observe(c);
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
      if (id === "quiet" && idlePush) {
        if (
          c.probeKey > 0 &&
          status === c.probeKey &&
          !c.queued &&
          Number.isSafeInteger(body) &&
          body > 5000 &&
          body <= (probeVersion === 2 ? 28000 : 20000)
        ) {
          c.grant = c.issued + body;
          if (c.grant > Date.now()) {
            evidence(c, Date.now(), "proof");
            if (stage === "registration")
              m.rampProofs = (m.rampProofs || 0) + 1;
            if (stage === "soak") m.soak.proofs++;
          }
        }
        return;
      }
      if (id === "dirty") {
        c.grant = 0;
        c.probeKey = 0;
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
      if (pending.timingKey)
        frameTiming.add(pending.timingKey, Date.now() - c.issued);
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
  function closed(e) {
    m.closed++;
    fail(
      Error("socket closed during " + stage + " " + e.code + " " + e.reason),
    );
  }
  async function connect(i) {
    const res = await worker.fetch(
      new Request(origin + "/api/live?q=1" + (idlePush ? "&probe=" + probeVersion : ""), {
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
    if (idlePush) plan(c);
    m.ready++;
  }
  const latency = (times) =>
    postWaves === 1
      ? times
      : new Map(
          Array.from(times, ([id, t]) => [id, t - (submitted.get(id) ?? 0)]),
        );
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
  // Pair milestones *by prompt* before taking quantiles. With multiple
  // responders the first ACK and the first decoded reply can be different
  // messages. A read can also be in flight before the ACK. Keep signed
  // observations and never interpret them as isolated network latencies.
  function pairedTimes() {
    const deliveryToAck = [], ackToVisible = [], ackToRead = [], readToVisible = [];
    for (const [p, visibleAt] of firstVisible) {
      const ack = firstReply.get(p), delivered = firstDelivery.get(p);
      if (ack === undefined || delivered === undefined) continue;
      deliveryToAck.push(ack - delivered);
      ackToVisible.push(visibleAt - ack);
      if (firstOwnerRead.has(p)) {
        const issued = firstOwnerRead.get(p);
        ackToRead.push(issued - ack);
        readToVisible.push(visibleAt - issued);
      }
    }
    return {
      matchedPrompts: ackToVisible.length,
      deliveryToAckMs: summary(deliveryToAck),
      ackToVisibleMs: summary(ackToVisible),
      visibleBeforeAck: ackToVisible.filter((v) => v < 0).length,
      matchedReads: readToVisible.length,
      readBeforeAck: ackToRead.filter((v) => v < 0).length,
      ackToReadStartMs: summary(ackToRead),
      readStartToVisibleMs: summary(readToVisible),
    };
  }
  function evidence(c, now, kind = "ack") {
    if (c.evidence && stage === "soak") {
      const gap = now - c.evidence;
      m.soak.maxEvidenceGapMs = Math.max(m.soak.maxEvidenceGapMs, gap);
      const transition = c.lastKind + "To" + kind;
      const pair = m.soak.gaps[transition] ??= { count: 0, max: 0, over5s: 0 };
      pair.count++;
      pair.max = Math.max(pair.max, gap);
      if (gap > 5000) { pair.over5s++; m.soak.over5s++; }
    }
    c.lastKind = kind;
    c.evidence = now;
  }
  // Drive the client deadlines independently of the server, including
  // earlier clients still online while the remaining cohort registers.
  let pumping = false,
    timer,
    periodic = 0;
  const ramp = {
    deferred: 0,
    startsDuringPosts: 0,
    acksDuringPosts: 0,
    acks: 0,
  };
  // One pending timer or ready slot per client. A lost proof can make
  // a whole room due at once. Serve already-due reads in order of the
  // estimated oldest presence, never before the client deadline. An idle
  // asker can reuse a 15s pulse; an answer screen can reuse a 10s renewal.
  // Estimate from client-visible state only. Keep the actual oldest
  // outstanding deadline and DB lapse witness independent of this order.
  const deadlines = new Map(), ready = new Map(), outstanding = new Map();
  const step = 50;
  let cursor = 0, oldest = Infinity, lag = 0;
  function nextRead(c) {
    return Math.max(
      c.grant || 0,
      c.checked + (c.p && !firstVisible.has(c.p) ? 2000 : 5000),
    );
  }
  function plan(c, after = 0) {
    const due = Math.max(cursor + 1, Math.ceil(Math.max(after, nextRead(c)) / step));
    let q = deadlines.get(due);
    if (!q) deadlines.set(due, (q = []));
    q.push(c);
  }
  function pump() {
    if (!pumping) return;
    const now = Date.now(),
      target = Math.floor(now / step);
    if (!cursor) cursor = target;
    while (cursor < target) {
      const bucket = deadlines.get(++cursor);
      if (!bucket) continue;
      deadlines.delete(cursor);
      for (const c of bucket) {
        if (now < nextRead(c) || c.busy || c.pending || c.queued) {
          plan(c, now + 1);
          continue;
        }
        const ageBucket = Math.floor(c.estimatedPulse / step);
        let q = ready.get(ageBucket);
        if (!q) ready.set(ageBucket, (q = { clients: [], index: 0 }));
        oldest = Math.min(oldest, ageBucket);
        c.due = cursor;
        q.clients.push(c);
        outstanding.set(cursor, (outstanding.get(cursor) || 0) + 1);
      }
    }
    while (ready.size && periodic < activeBatch * pipeline) {
      const q = ready.get(oldest);
      if (!q) { oldest++; continue; }
      const c = q.clients[q.index++];
      if (q.index === q.clients.length) {
        ready.delete(oldest);
        if (!ready.size) oldest = Infinity;
      }
      const remaining = outstanding.get(c.due) - 1;
      if (remaining) outstanding.set(c.due, remaining);
      else outstanding.delete(c.due);
      if (c.busy || c.pending || c.queued || now < nextRead(c)) {
        plan(c, now + 1);
        continue;
      }
      const delayMs = now - nextRead(c);
      if (stage === "soak") frameTiming.add("driverWait", delayMs);
      m.maxLaunchDelayMs = Math.max(m.maxLaunchDelayMs || 0, delayMs);
      if (stage === "soak")
        m.soak.maxLaunchDelayMs = Math.max(m.soak.maxLaunchDelayMs || 0, delayMs);
      periodic++;
      const counts = stage === "soak" ? m.soak : ramp;
      scheduled(c, counts)
        .catch(fail)
        .finally(() => {
          periodic--;
          plan(c);
        });
    }
    lag = outstanding.size
      ? (target - outstanding.keys().next().value) * step : 0;
    m.maxQueueLagMs = Math.max(m.maxQueueLagMs || 0, lag, m.maxLaunchDelayMs || 0);
    if (stage === "soak")
      m.soak.maxQueueLagMs = Math.max(
        m.soak.maxQueueLagMs || 0, lag, m.soak.maxLaunchDelayMs || 0,
      );
    timer = setTimeout(
      pump,
      ready.size
        ? 4
        : Math.max(1, (cursor + 1) * step - Date.now()),
    );
  }
  async function drain() {
    pumping = false;
    clearTimeout(timer);
    while (periodic) await delay(10);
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
    if (idlePush) {
      pumping = true;
      pump();
    }
    for (let i = 0; i < actors.length; i += batch) {
      // Hold back NEW connections when authenticated readers are overdue.
      // All established clients stay live throughout the entire ramp.
      if (idlePush) {
        let reportAt = Date.now() + 5000;
        while (lag > 250) {
          await delay(20);
          if (Date.now() >= reportAt) {
            console.warn("ramp backlog", JSON.stringify({
              ready: m.ready, lag, periodic, sent: m.sent, acked: m.acked,
              proofs: m.rampProofs ?? 0, rowsWritten: d1.rowsWritten,
            }));
            reportAt = Date.now() + 5000;
          }
        }
      }
      const part = actors.slice(i, i + batch);
      // Refresh this cohort in the fixture so long registration does not launch
      // thousands of synthetic catch-up sweeps. Excluded from application counters.
      if (!activeRounds && !soakSeconds)
        await touch.bind(JSON.stringify(part.map(([id]) => id))).run();
      await Promise.all(part.map((_, j) => connect(i + j)));
      if (Math.floor(i / 5000) !== Math.floor(m.ready / 5000))
        console.warn(
          "pairs ready",
          m.ready,
          Date.now() - t,
          ...(idlePush
            ? [m.rampProofs ?? 0, m.maxQueueLagMs, m.sent - m.ready]
            : []),
        );
    }
    if (idlePush) {
      while (lag > 100) await delay(20);
      await drain();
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
      m.waves = [];
      const initial = askers.length - postWaves + 1;
      for (let w = 0; w < postWaves; w++) {
        const due = Math.floor((w * soakSeconds * 1000) / postWaves);
        if (w && elapsed() < due) await delay(due - elapsed());
        const cohort = w ? [askers[initial + w - 1]] : askers.slice(0, initial);
        const at = w ? elapsed() : 0;
        await Promise.all(
          cohort.map(async (c) => {
            if (c.busy)
              await new Promise((resolve) => {
                c.resume = resolve;
              });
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
            submitted.set(c.p, at);
            release(c);
          }),
        );
        m.routedMs ??= elapsed();
        m.waves.push({
          count: cohort.length,
          atMs: at,
          routeMs: elapsed() - at,
        });
        last = Date.now();
      }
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
    if (idlePush) {
      // QA-only witness. No user, rate limit or timestamp writes. Catch a
      // lapse even when a read restores presence before the next sample.
      await env.DB.prepare("create table qa_lapse (age integer, mode text)").run();
      await env.DB.prepare(
        `create trigger qa_renewal before update of seen on users
        when old.seen<unixepoch()-45 or new.seen<unixepoch()-45
        begin insert into qa_lapse values(unixepoch()-min(old.seen,new.seen),old.mode); end`,
      ).run();
      const recent = async () =>
        await env.DB.prepare(
          "select count(*) recent, sum(mode='answer') recentResponders, unixepoch() atSec, min(seen) oldest, (select count(*) from qa_lapse) expiredRenewals from users where active=1 and seen>=unixepoch()-45",
        ).all();
      const initial = await recent();
      let oldest = initial.results[0].oldest;
      const stats = (m.soak = {
        maxPresenceBoundSec: initial.results[0].atSec - oldest,
        expiredRenewals: 0,
        targetRounds: soakSeconds / 5,
        rounds: 0,
        lateRounds: 0,
        proofs: 0,
        acks: 0,
        over5s: 0,
        gaps: {},
        maxEvidenceGapMs: 0,
        maxReadGapMs: 0,
        peakBytes: initial.meta.size_after,
        startsDuringPosts: 0,
        acksDuringPosts: 0,
        deferred: 0,
        minRecent: initial.results[0].recent,
        minResponders: initial.results[0].recentResponders,
      });
      stage = "soak";
      if (profileWrites) {
        m.registrationWriteRows = { ...m.writeRows };
        for (const key in m.writeRows) m.writeRows[key] = 0;
      }
      const began = Date.now();
      d1 = m.mixedD1 = tally();
      posting = post();
      posting.catch(fail);
      pumping = true;
      pump();
      for (let i = 1; i <= stats.targetRounds; i++) {
        const due = began + i * 5000;
        if (due > Date.now()) await delay(due - Date.now());
        const started = Date.now();
        const sample = await recent();
        const sampled = Date.now();
        stats.maxSampleLagMs = Math.max(
          stats.maxSampleLagMs || 0,
          started - due,
        );
        stats.maxSampleDBMs = Math.max(
          stats.maxSampleDBMs || 0,
          sampled - started,
        );
        stats.rounds++;
        if (Date.now() - due >= 5000) stats.lateRounds++;
        const { recent: n, recentResponders, atSec } = sample.results[0];
        // With no account, mode or session changes in this workload, seen
        // is monotone. Even the oldest previous value must have remained
        // inside the presence window to certify the whole interval.
        stats.maxPresenceBoundSec = Math.max(
          stats.maxPresenceBoundSec,
          atSec - oldest,
        );
        stats.expiredRenewals = sample.results[0].expiredRenewals;
        if (stats.expiredRenewals && !stats.lapses)
          stats.lapses = (await env.DB.prepare(
            "select mode, count(*) n, min(age) youngestSec, max(age) oldestSec from qa_lapse group by mode",
          ).all()).results;
        oldest = sample.results[0].oldest;
        stats.minRecent = Math.min(n, stats.minRecent);
        stats.minResponders = Math.min(recentResponders, stats.minResponders);
        stats.peakBytes = Math.max(stats.peakBytes, sample.meta.size_after);
        stats.d1 = { ...d1 };
        stats.elapsedMs = Date.now() - began;
        stats.closed = m.closed;
        stats.receipts = viewed.size;
        stats.maxReadAgeMs = 0;
        stats.maxEvidenceAgeMs = 0;
        const checkpoint = Date.now();
        stats.maxPendingAgeMs ??= 0;
        for (const c of clients) {
          if (c.pending?.timingKey)
            stats.maxPendingAgeMs = Math.max(stats.maxPendingAgeMs, checkpoint - c.issued);
          stats.maxReadAgeMs = Math.max(
            stats.maxReadAgeMs,
            checkpoint - c.checked,
          );
          stats.maxEvidenceAgeMs = Math.max(
            stats.maxEvidenceAgeMs,
            checkpoint - c.evidence,
          );
        }
        stats.maxReadGapMs = Math.max(stats.maxReadGapMs, stats.maxReadAgeMs);
        stats.maxEvidenceGapMs = Math.max(
          stats.maxEvidenceGapMs,
          stats.maxEvidenceAgeMs,
        );
        stats.posted = submitted.size;
        stats.answered = firstReply.size;
        stats.confirmed = answers.size;
        stats.visible = visible.size;
        stats.firstVisibleMs = summary(latency(firstVisible));
        if (i % 12 === 0 || i === stats.targetRounds) stats.paired = pairedTimes();
        stats.maxQueueLagIncludingRampMs = m.maxQueueLagMs;
        if (
          started - due > 1000 ||
          sampled - started > 1000 ||
          lag > 3000 ||
          n < clients.length
        )
          console.warn(
            "late sample",
            JSON.stringify({
              i,
              lag,
              lateMs: started - due,
              sampleMs: sampled - started,
              n,
              readAge: stats.maxReadAgeMs,
              acks: stats.acks,
              proofs: stats.proofs,
              statements: d1.statements,
            }),
          );
        if (i <= 12 || i % 12 === 0 || stats.expiredRenewals ||
            n < clients.length || recentResponders < clients.length - questions ||
            stats.maxReadGapMs >= 45000 || stats.lateRounds || m.closed) {
          stats.timingMs = frameTiming.snapshot();
          console.warn("soak progress", JSON.stringify(stats));
        }
      }
      await drain();
      stats.elapsedMs = Date.now() - began;
      stats.syncPerSecond = (1000 * stats.acks) / stats.elapsedMs;
      stats.d1 = { ...d1 };
      stats.missedRounds = Math.max(0, stats.targetRounds - stats.rounds);
      stats.presenceCovered =
        stats.expiredRenewals === 0 && stats.minRecent === clients.length;
      stats.strictFiveSeconds = stats.maxEvidenceGapMs <= 5000;
      stats.cadenceMet =
        stats.presenceCovered &&
        !stats.lateRounds &&
        stats.maxReadGapMs < 45000 &&
        stats.acks + stats.proofs >= stats.rounds * clients.length;
      check(!d1.missing, "missing counters");
    } else if (activeRounds || soakSeconds) {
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
    if (profileWrites && idlePush) {
      m.mixedWriteRows = { ...m.writeRows };
      check(Object.values(m.mixedWriteRows).reduce((a,b)=>a+b,0) === d1.rowsWritten, "write profile discrepancy");
      for (const key in m.writeRows) m.writeRows[key] = 0;
    }
    if (idlePush) m.soak.timingMs = frameTiming.snapshot();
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
    const assigned = new Map();
    for (const { p, u } of (
      await env.DB.prepare("select u,p from assignments where skip=0").all()
    ).results) {
      if (!assigned.has(u)) assigned.set(u, []);
      assigned.get(u).push(p);
    }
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
    m.missingAssignments = 0;
    m.pulledAssignments = pulled.size;
    m.pullOnlyWithoutHint = 0;
    m.noHint = 0;
    for (let i = questions; i < clients.length; i++)
      if (assigned.has(actors[i][0])) {
        m.assigned++;
        for (const p of assigned.get(actors[i][0]))
          if (!clients[i].delivered?.has(p)) m.missingAssignments++;
        if (!clients[i].notified) {
          m.noHint++;
          if (
            assigned
              .get(actors[i][0])
              .every(
                (p) =>
                  pulled.has(actors[i][0] + ":" + p) &&
                  clients[i].delivered?.has(p),
              )
          )
            m.pullOnlyWithoutHint++;
          else m.missedRecipients++;
        }
      }
    Object.assign(m, {
      answers: answers.size,
      visible: visible.size,
      unanswered: questions - firstReply.size,
      unansweredRate: (questions - firstReply.size) / questions,
      answersPerQuestion: { histogram, mean, cv },
      firstDeliveryMs: summary(latency(firstDelivery)),
      firstReplyMs: summary(latency(firstReply)),
      firstVisibleMs: summary(latency(firstVisible)),
      paired: pairedTimes(),
      answeredWithin1s: [...latency(firstReply).values()].filter(
        (t) => t <= 1000,
      ).length,
      visibleWithin1s: [...latency(firstVisible).values()].filter(
        (t) => t <= 1000,
      ).length,
      missedAskers: askers.filter((c) => firstReply.has(c.p) && !c.notified)
        .length,
      missedVisible: [...answers.keys()].filter((id) => !visible.has(id))
        .length,
    });
    d1 = m.reconcileD1 = tally();
    const received = new Set(viewed.keys());
    for (const [id, p] of viewed)
      check(answers.get(id) === p && visible.has(id), "wrong receipt");
    m.liveReceipts = viewed.size;
    await Promise.all(
      askers.map(async (c) => {
        await read(c);
        const replies = (c.replies ?? []).filter((r) => !viewed.has(r.id));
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
      // Finish the oldest leases first. Recheck the renewal witness after
      // the terminal round, not just at the last five-second sample.
      if (idlePush) clients.sort((a, b) => a.checked - b.checked);
      m.postSync = await round();
      if (idlePush) {
        m.postSync.expiredRenewals = (await env.DB
          .prepare("select count(*) n from qa_lapse").first()).n;
        check(!m.postSync.expiredRenewals, "expired during terminal audit");
      }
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
      (idlePush && m.missingAssignments) ||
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

// Keep the local control channel streaming for a full day. Whitespace
// before the JSON report does not count as socket activity or progress.
// Finish reading the fixture before returning the response headers.
async function control(exercise, worker, req, env, ctx, makeTiming) {
  const data = await req.json();
  return new Response(
    new ReadableStream({
      async start(controller) {
        const heartbeat = () => controller.enqueue(new Uint8Array([32]));
        heartbeat();
        const tick = setInterval(heartbeat, 10000);
        try {
          const result = await exercise(worker, data, env, ctx, makeTiming);
          controller.enqueue(new Uint8Array(await result.arrayBuffer()));
          controller.close();
        } finally {
          clearInterval(tick);
        }
      },
    }),
    { headers: { "Content-Type": "application/json" } },
  );
}
const entry =
  'import worker from "./index.js";export default{fetch(req,env,ctx){return (' +
  control.toString() +
  ")(" +
  exercise.toString() +
  ",worker,req,env,ctx," + pairTiming.toString() + ")}};";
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
    // Spread the 24-hour account maturity transition over a full day in
    // day-long trials. Registration of 100k accounts in one second would
    // otherwise cause an artificial simultaneous EMP eligibility change.
    // Do this only during fixture construction, before any socket opens.
    if (info.spreadAccountAge)
      await db
        .prepare(
          "update users set created=created-cast(86400.0*(rowid-1)/? as integer)",
        )
        .bind(users)
        .run();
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
      idlePush,
      probeVersion,
      profileWrites,
      postWaves,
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
  report({
    status: "failed",
    reason: e.message.slice(0, 200),
    cause: e.cause?.code,
  });
  console.error(e.stack?.slice(0, 500));
  process.exitCode = 1;
} finally {
  await mf.dispose();
  clearTimeout(timer);
}
