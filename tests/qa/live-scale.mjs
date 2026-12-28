// node tests/qa/live-scale.mjs . 1000x52   (after npm run build)
// One real loopback WS per actor, compact delta frames, actual dist Worker and local D1.
// Actors sync on dirty only by default. FALLBACK_MS=5000 adds one timed responder
// poll then a 2s asker poll. No SQL-based dispatch, typing or DOM costs.
// TRACE_SEND=1 counts cross-context workerd send errors. The probe rethrows them.
// ACTIVE_SYNC=1 runs one additional authenticated sync per connection before posting.
// PROFILE_SQL=1 groups D1 work by operation in the local fixture only.
// READY_AGE=0/6/12 sets presence age after connection setup for diagnostic controls.
// Measure the first reply ACK and first answer visible in an asker's decoded snapshot
// separately. After the burst only, reconcile all askers and post HTTP view receipts.
import { prepare, audit, secret } from "./scale.mjs";
import { localHttp } from "./worker-fixture.mjs";
import { checkpoint } from "./schema.mjs";
import { database } from "../db.mjs";
import { Miniflare, Log, LogLevel } from "miniflare";
import WebSocket from "ws";
import { globSync, readFileSync } from "node:fs";
import { createHmac, randomUUID as uuid } from "node:crypto";
import { cpus } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const [users, questions] = (process.argv[3] ?? "1000x52")
  .split("x")
  .map(Number);
const batch = Number(process.env.CONNECT_BATCH ?? 64),
  quietMs = Number(process.env.QUIET_MS ?? (users >= 2048 ? 1200 : 500));
const fallbackMs = Number(process.env.FALLBACK_MS ?? 0),
  traceSend = process.env.TRACE_SEND === "1";
assert(Number.isSafeInteger(fallbackMs) && fallbackMs >= 0);
const frameTimeoutMs = Number(process.env.FRAME_TIMEOUT_MS ?? 6500);
const timeout = Number(process.env.TIMEOUT_SECONDS ?? 180);
assert(
  [users, questions, batch, quietMs, frameTimeoutMs, timeout].every(
    (x) => Number.isSafeInteger(x) && x > 0,
  ),
);
assert(users > questions);
const activeSync = process.env.ACTIVE_SYNC === "1";
const profileSQL = process.env.PROFILE_SQL === "1";
const readyAge =
  process.env.READY_AGE === undefined ? null : Number(process.env.READY_AGE);
assert(
  readyAge === null ||
    (Number.isSafeInteger(readyAge) && readyAge >= 0 && readyAge < 45),
);
const info = {
  profileSQL,
  readyAge,
  activeSync,
  users,
  questions,
  batch,
  quietMs,
  fallbackMs,
  traceSend,
  frameTimeoutMs,
  node: process.version,
  cpu: cpus()[0].model,
  scope:
    "compiled Worker in local workerd; loopback WebSocket, first dirty-triggered read, one immediate top-prompt reply per responder; no browser, WAN or thinking time",
};
const metrics = {
  connected: 0,
  ready: 0,
  local: 0,
  sends: 0,
  acks: 0,
  dirty: 0,
  dirtyReads: 0,
  fallbackReads: 0,
  bytesIn: 0,
  bytesOut: 0,
  unexpectedClose: 0,
};
let stage = "fixture";
const suite = performance.now();
const ms = (x) => Math.round(x * 10) / 10;
const summary = (values) => {
  const rows = [...values].sort((a, b) => a - b),
    n = rows.length;
  return n
    ? {
        min: ms(rows[0]),
        p50: ms((rows[Math.floor((n - 1) / 2)] + rows[Math.floor(n / 2)]) / 2),
        p95: ms(rows[Math.ceil(n * 0.95) - 1]),
        max: ms(rows.at(-1)),
      }
    : null;
};
const within = (map) => [...map.values()].filter((t) => t <= 1000).length;

// Only in this isolated test fixture. The observer also receives SQL issued by
// subsequent socket frames, long after the 101 response has been returned.
// Aggregate only fixed operation names. No SQL text, bind values or user data leave workerd.
function profiler(db, counts) {
  function classify(q) {
    if (q.includes("from shortlist as users")) return "shortlist";
    if (q.startsWith("insert or ignore into assignments")) return "assign";
    if (q.includes("actor_data")) return "admit";
    if (q.includes("from users as viewer")) return "whileWaiting";
    if (q.includes("select min(seen)+46")) return "market";
    if (q.includes("wave_lease")) return "lease";
    if (q.includes("due,") && q.includes("drained")) return "pulse";
    if (q.includes("set seen=")) return "seen";
    if (q.includes("extraUntil") && q.includes("covered")) return "inbox";
    if (q.includes("as q3") || q.includes("json_array(balance,")) return "emp";
    if (q.includes("insert into responses")) return "reply";
    if (q.includes("insert into prompts")) return "prompt";
    return "other";
  }
  const wrap = (s, op) => {
    const stmt = { s, op, bind: (...a) => wrap(s.bind(...a), op) };
    for (const name of ["run", "first", "all"])
      stmt[name] = async (...a) => {
        const r = await s[name](...a);
        count(op, r);
        return r;
      };
    return stmt;
  };
  function count(op, r) {
    const key = "sql_" + op;
    counts[key] = (counts[key] ?? 0) + 1;
    counts[key + "Rows"] =
      (counts[key + "Rows"] ?? 0) + (r.meta?.rows_read ?? 0);
  }
  return {
    routingScope: db,
    prepare(q) {
      return wrap(db.prepare(q), classify(q.trim()));
    },
    async batch(statements) {
      const rows = await db.batch(statements.map((s) => s.s));
      rows.forEach((r, i) => count(statements[i].op, r));
      return rows;
    },
  };
}
const wrapper = `
import worker from "./index.js";
const instrument = ${profileSQL ? profiler.toString() : "null"};
const counts={statements:0,rowsRead:0,rowsWritten:0,missing:0,crossContextErrors:0};
if(${traceSend}){
 const send=WebSocket.prototype.send;
 WebSocket.prototype.send=function(...args){
  try{return send.apply(this,args)}
  catch(e){if(e.message.includes("different request"))counts.crossContextErrors++;throw e}
 };
}
function observe(channel,r,w){
  if(!Number.isFinite(r)||!Number.isFinite(w)){counts.missing++;return}
  counts.statements++;counts.rowsRead+=r;counts.rowsWritten+=w;
}
export default { fetch(req,env,ctx){
 if(new URL(req.url).pathname==="/__qa/counts")return Response.json(counts);
 return worker.fetch(req,{DB:instrument ? instrument(env.DB,counts) : env.DB,BUCKET:env.BUCKET,NE3XS_TEST_OBSERVER:observe},ctx);
}};`;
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
    { type: "ESModule", path: "dist/server/qa-live.js", contents: wrapper },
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
const delta = (before, after) =>
  Object.fromEntries(
    Object.keys(after).map((k) => [k, after[k] - (before[k] ?? 0)]),
  );
function restore(client, frame) {
  if (typeof frame === "number") return client.state;
  if (frame.full) client.state = frame.full;
  else {
    assert.equal(frame.b, client.version, "delta missing base");
    const rows = (old, patch) =>
      patch
        ? patch.map((x) => {
            if (Array.isArray(x)) {
              const [at, changed, unset] = x;
              assert(old[at]);
              const row = { ...old[at], ...changed };
              for (const key of unset) delete row[key];
              return row;
            }
            if (typeof x !== "number") return x;
            assert(old[x]);
            return old[x];
          })
        : old;
    client.state = {
      ...client.state,
      ...frame.m,
      prompts: rows(client.state.prompts, frame.p),
      replies: rows(client.state.replies, frame.r),
    };
  }
  client.version = frame.v;
  return client.state;
}

const clients = [],
  firstReply = new Map(),
  firstVisible = new Map(),
  firstDelivery = new Map(),
  commits = new Map();
const alerted = new Set(),
  readers = new Set(),
  visible = new Set();
const frames = { post: [], responderSync: [], answer: [], ownerSync: [] };
const firstHint = new Map(),
  receiptStart = new Map();
let start,
  lastActivity,
  active = 0,
  seq = 0;
const elapsed = () => performance.now() - start;
let fail;
const error = new Promise((_, reject) => (fail = reject));
function send(c, route, payload) {
  assert(!c.pending, "overlapping requests");
  const id = ++seq;
  const frame = JSON.stringify(
    payload
      ? [id, route, JSON.stringify(payload), uuid(), 1]
      : [id, route, c.version],
  );
  metrics.sends++;
  metrics.bytesOut += Buffer.byteLength(frame);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () =>
        reject(
          Error(
            "frame timeout actor=" +
              c.i +
              " route=" +
              (payload ? route : "sync"),
          ),
        ),
      frameTimeoutMs,
    );
    const op =
      stage !== "burst"
        ? null
        : payload
          ? route === "prompt"
            ? "post"
            : "answer"
          : c.ask
            ? "ownerSync"
            : "responderSync";
    c.pending = { id, resolve, reject, timeout, op, sent: performance.now() };
    c.ws.send(frame);
  });
}
async function read(c) {
  const frame = await send(
    c,
    c.prompt ? "sync/events?cursor=0&wait=" + c.prompt : 0,
  );
  const state = restore(c, frame);
  if (!c.checked) {
    assert.equal(
      state.local,
      createHmac("sha256", secret)
        .update("local:" + c.u)
        .digest("hex"),
    );
    assert.equal(state.mode, c.ask ? "ask" : "answer");
    assert.equal(state.prompts.length + state.replies.length, 0);
    c.checked = true;
  }
  return state;
}
async function react(c) {
  if (c.busy || c.pending || !c.queued || stage !== "burst") return;
  active++;
  c.busy = true;
  try {
    while (c.queued) {
      if (c.queued === "poll") metrics.fallbackReads++;
      else metrics.dirtyReads++;
      c.queued = false;
      const started = elapsed();
      const { prompts, replies } = await read(c);
      if (c.ask) {
        for (const r of replies) {
          assert.equal(r.p, c.prompt, "foreign answer");
          visible.add(r.id);
          if (!firstVisible.has(r.p)) {
            firstVisible.set(r.p, elapsed());
            receiptStart.set(r.p, started);
          }
        }
      } else if (prompts.length) {
        readers.add(c.u);
        for (const p of prompts)
          if (!firstDelivery.has(p.id)) firstDelivery.set(p.id, elapsed());
        if (!c.answered) {
          c.answered = true;
          const p = prompts[0].id;
          const r = await send(c, "reply", {
            p,
            body: "おすすめです " + c.i,
            ask: 0,
          });
          if (!firstReply.has(p)) firstReply.set(p, elapsed());
          assert(r.id && !commits.has(r.id));
          commits.set(r.id, p);
        }
      }
    }
  } finally {
    c.busy = false;
    active--;
    lastActivity = performance.now();
  }
}
async function connect(who, i, url, base) {
  const ws = new WebSocket(url, {
    origin: base.origin,
    headers: { Cookie: "__Host-ne3xs=" + who.token },
    perMessageDeflate: false,
    handshakeTimeout: 15000,
  });
  const c = { ...who, i, ws, version: 0, ask: i < questions };
  clients[i] = c;
  // Keep failures fatal. Classify a local upgrade error without recording
  // raw headers, cookies, request paths, response bytes or account IDs.
  ws.once("unexpected-response", (request, response) => {
    let sample = "";
    response.setEncoding("utf8");
    response.on("data", (part) => {
      if (sample.length < 4096) sample += part.slice(0, 4096 - sample.length);
    });
    const failed = () => {
      const category =
        /different request|different context/i.test(sample) ? "context" :
        /out of memory|memory limit/i.test(sample) ? "memory" :
        /too many open files|EMFILE/i.test(sample) ? "descriptors" :
        /canceled|cancelled|hanging promise/i.test(sample) ? "cancelled" :
        /D1_ERROR|SQLITE_/i.test(sample) ? "database" :
        /overloaded|CPU time/i.test(sample) ? "overload" :
        sample ? "other" : "empty";
      metrics.upgradeFailure = { status: response.statusCode, category };
      fail(Error("local upgrade " + response.statusCode + " " + category));
      request.destroy();
    };
    response.once("error", failed);
    response.once("end", failed);
  });
  ws.on("error", (e) => fail(Error("socket actor=" + i + " " + e.message)));
  ws.on("close", (code, reason) => {
    if (stage === "cleanup") return;
    metrics.unexpectedClose++;
    fail(
      Error(
        "close actor=" +
          i +
          " code=" +
          code +
          " reason=" +
          reason.toString().slice(0, 100),
      ),
    );
  });
  ws.on("message", (data) => {
    try {
      metrics.bytesIn += data.length;
      const [id, status, body] = JSON.parse(data.toString());
      if (id === "local") {
        metrics.local++;
        return;
      }
      if (id === "dirty") {
        if (stage !== "burst") return;
        metrics.dirty++;
        alerted.add(c.u);
        if (c.ask && !firstHint.has(c.u)) firstHint.set(c.u, elapsed());
        lastActivity = performance.now();
        c.queued = true;
        react(c).catch(fail);
        return;
      }
      if (typeof id === "string") throw Error("unexpected signal " + id);
      assert.equal(id, c.pending?.id, "unmatched socket frame");
      const { resolve, reject, timeout } = c.pending;
      clearTimeout(timeout);
      if (c.pending.op)
        frames[c.pending.op].push(performance.now() - c.pending.sent);
      c.pending = null;
      if (status === 200) {
        metrics.acks++;
        resolve(body);
      } else
        reject(
          Error("actor=" + i + " status=" + status + " error=" + body?.error),
        );
    } catch (e) {
      fail(e);
    }
  });
  await new Promise((resolve) => ws.once("open", resolve));
  metrics.connected++;
  await read(c);
  metrics.ready++;
}

async function run() {
  const db = await mf.getD1Database("DB"),
    base = await mf.ready,
    http = await localHttp(mf);
  const snapshot = async () =>
    (await http(new URL("/__qa/counts", base), { headers: {} })).json();
  const url = new URL("/api/live?q=1", base);
  url.protocol = "ws:";
  stage = "seed";
  const actors = await seed(db);
  stage = "connect";
  const opened = performance.now();
  for (let i = 0; i < users; i += batch)
    await Promise.all(
      actors.slice(i, i + batch).map((a, j) => connect(a, i + j, url, base)),
    );
  const openMs = ms(performance.now() - opened);
  if (activeSync) {
    assert.equal(readyAge, null, "active sync cannot override presence");
    stage = "active";
    const prior = await snapshot(),
      from = performance.now(),
      acks = metrics.acks;
    for (let i = 0; i < clients.length; i += batch)
      await Promise.all(clients.slice(i, i + batch).map(read));
    metrics.activeMs = ms(performance.now() - from);
    metrics.activeAcks = metrics.acks - acks;
    assert.equal(metrics.activeAcks, users);
    metrics.activeD1 = delta(prior, await snapshot());
    metrics.recent = (
      await db
        .prepare(
          "select count(*) n from users where active=1 and seen>=unixepoch()-45",
        )
        .first()
    ).n;
  }
  if (readyAge !== null)
    await db
      .prepare("update users set seen=unixepoch()-?")
      .bind(readyAge)
      .run();
  const ready = await snapshot();
  assert(
    ready.statements > 0 && ready.missing === 0,
    "missing Worker SQL observer",
  );
  assert(clients.every((c) => c.ws.readyState === WebSocket.OPEN));
  const askers = clients.slice(0, questions);
  stage = "burst";
  start = lastActivity = performance.now();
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
      assert(p.id);
      c.prompt = p.id;
      if (c.queued) react(c).catch(fail);
    }),
  );
  const routedMs = ms(elapsed());
  lastActivity = performance.now();
  while (active || performance.now() - lastActivity < quietMs) await delay(10);
  if (fallbackMs) {
    // No assignment oracle. Poll all inactive responders once at the selected deadline.
    await delay(Math.max(0, fallbackMs - elapsed()));
    metrics.preRecovery = {
      atMs: ms(elapsed()),
      dirty: metrics.dirty,
      answers: commits.size,
      visible: visible.size,
    };
    const poll = async (c) => {
      if (c.busy || c.pending || c.queued) return;
      c.queued = "poll";
      await react(c);
    };
    await Promise.all(
      clients
        .slice(questions)
        .filter((c) => !c.answered)
        .map(poll),
    );
    if (visible.size < commits.size) {
      await delay(2000);
      await Promise.all(askers.map(poll));
    }
    while (active || performance.now() - lastActivity < quietMs)
      await delay(10);
  }
  const burstMs = ms(lastActivity - start);
  stage = "observe";
  const afterBurst = await snapshot();
  const assigned = (
    await db.prepare("select distinct u from assignments where skip=0").all()
  ).results;
  // Inspect uncovered roots only after the observation window. Keep only
  // aggregate counts. One recipient can have multiple open assignments.
  if (firstReply.size !== questions) {
    const byRoot = await db
      .prepare(
        `
      select h.id,
        count(i.u) slots,
        sum(case when u.mode='ask' then 1 else 0 end) asking,
        sum(case when u.mode='answer' then 1 else 0 end) answering,
        sum(case when u.mode='answer' and exists(select 1 from responses r where r.u=u.id and r.p<>h.id) then 1 else 0 end) answeredOther
      from prompts h left join assignments i on i.p=h.id and i.skip=0
      left join users u on u.id=i.u
      where not exists(select 1 from responses r where r.p=h.id)
      group by h.id`,
      )
      .all();
    metrics.unansweredDetail = byRoot.results.map(({ id, ...counts }) => ({
      ...counts,
      seen: firstDelivery.has(id),
    }));
  }
  const askerIDs = new Set(askers.map((c) => c.u));
  const assignedResponders = assigned.filter(({ u }) => !askerIDs.has(u));
  const missedRecipients = assignedResponders.filter(
    ({ u }) => !alerted.has(u),
  ).length;
  const missedAskers = askers.filter(
    (c) => firstReply.has(c.prompt) && !alerted.has(c.u),
  ).length;
  const missedVisible = [...commits.keys()].filter(
    (id) => !visible.has(id),
  ).length;
  const counts = new Map(askers.map((c) => [c.prompt, 0]));
  for (const p of commits.values()) {
    assert(counts.has(p));
    counts.set(p, counts.get(p) + 1);
  }
  const histogram = {};
  for (const n of counts.values()) histogram[n] = (histogram[n] ?? 0) + 1;
  const mean = commits.size / questions;
  const cv = mean
    ? Math.sqrt(
        [...counts.values()].reduce((s, x) => s + (x - mean) ** 2, 0) /
          questions,
      ) / mean
    : null;
  Object.assign(metrics, {
    frameMs: Object.fromEntries(
      Object.entries(frames).map(([k, a]) => [
        k,
        { count: a.length, ...summary(a) },
      ]),
    ),
    firstOwnerHintMs: summary(firstHint.values()),
    firstOwnerReadMs: summary(
      [...firstVisible].map(([p, t]) => t - receiptStart.get(p)),
    ),
    openMs,
    routedMs,
    burstMs,
    assigned: assignedResponders.length,
    recipients: readers.size,
    missedRecipients,
    missedAskers,
    missedVisible,
    visible: visible.size,
    answers: commits.size,
    unanswered: questions - firstReply.size,
    unansweredRate: (questions - firstReply.size) / questions,
    answersPerQuestion: { histogram, mean, cv },
    firstDeliveryMs: summary(firstDelivery.values()),
    firstReplyMs: summary(firstReply.values()),
    firstVisibleMs: summary(firstVisible.values()),
    answeredWithin1s: within(firstReply),
    visibleWithin1s: within(firstVisible),
    openingD1: activeSync ? delta(metrics.activeD1, ready) : ready,
    burstD1: delta(ready, afterBurst),
  });
  stage = "reconcile";
  const received = new Set();
  await Promise.all(
    askers.map(async (c) => {
      const { replies } = await read(c);
      for (const r of replies) {
        assert.equal(r.p, c.prompt);
        assert(!received.has(r.id));
        received.add(r.id);
      }
      for (let j = 0; j < replies.length; j += 12) {
        const [r, ...also] = replies.slice(j, j + 12).map((x) => x.id);
        const res = await http(new URL("/api/viewed", base), {
          method: "POST",
          headers: {
            cookie: "__Host-ne3xs=" + c.token,
            "Content-Type": "application/json",
            "Idempotency-Key": uuid(),
            "X-NE3XS-Client": "1",
            "X-NE3XS-UI": "simple",
          },
          body: JSON.stringify({ r, also: also.length ? also : undefined }),
        });
        assert.equal(res.status, 200, "view failed");
      }
    }),
  );
  assert.deepEqual(
    received,
    new Set(commits.keys()),
    "visible replies must equal accepted replies after reconciliation",
  );
  const final = await snapshot();
  assert.equal(final.missing, 0);
  metrics.reconcileD1 = delta(afterBurst, final);
  metrics.total = delta(ready, final);
  assert(metrics.total.statements > 0);
  stage = "audit";
  const emp = await audit(db);
  metrics.emp = emp;
  assert.equal(emp.prompts, questions);
  assert.equal(emp.answers, commits.size);
  assert.equal(emp.rewards, emp.distinctRewards);
  assert.equal(emp.wallets, emp.rewards * 1e6);
  assert.equal(emp.wrongRecipient + emp.wrongPayout + emp.mismatches, 0);
  assert.equal(emp.net ?? 0, 0);
  assert(emp.low >= 0);
  assert.equal(metrics.sends, metrics.acks);
  assert(clients.every((c) => c.ws.readyState === WebSocket.OPEN));
  return missedRecipients ||
    missedAskers ||
    missedVisible ||
    firstReply.size !== questions
    ? "incomplete"
    : "ok";
}

function report(status, reason) {
  console.log(
    JSON.stringify({
      ...info,
      status,
      stage,
      reason,
      elapsedMs: ms(performance.now() - suite),
      metrics,
    }),
  );
}
const timer = setTimeout(() => {
  report("timeout");
  process.exit(1);
}, timeout * 1000);
try {
  const result = await Promise.race([run(), error]);
  report(result);
  if (result !== "ok") process.exitCode = 1;
} catch (e) {
  report("failed", e.message.slice(0, 250));
  console.error(e.stack?.slice(0, 450));
  process.exitCode = 1;
} finally {
  stage = "cleanup";
  for (const c of clients)
    if (c) {
      clearTimeout(c.pending?.timeout);
      c.ws.terminate();
    }
  await mf.dispose();
  clearTimeout(timer);
}
