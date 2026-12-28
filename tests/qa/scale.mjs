// One fresh local D1 per process. Run once per trial from the repo root:
// node tests/qa/scale.mjs . 100000x52 targeted
// CONCURRENCY=512 TIMEOUT_SECONDS=900 node tests/qa/scale.mjs ../baseline 100000x52 all
// Uses actual Request/Response, auth, routing, sync, reply, view and EMP code.
// Counts include every API call and exclude fixture setup and audit queries.
// "targeted": poll exactly the initial recipients signaled by the real router.
// "all": every answerer polls once in bounded waves in random insertion order.
// The asker poll follows the replies. No socket, network or human delays.
// RETRY_VIEWS=1 retries only explicitly rate-limited receipts at the next minute.
// WORKER=1 after npm run build dispatches independent requests to dist in workerd.
// In that mode targeted is an oracle (read initial recipient IDs via QA SQL).
import { workerFixture, localHttp } from "./worker-fixture.mjs";
const compiled = process.env.WORKER === "1";
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID as uuid } from "node:crypto";
import { checkpoint, migrateD1 } from "./schema.mjs";
import { pathToFileURL } from "node:url";
import { cpus } from "node:os";
console.info = console.error; // reserve stdout for JSON Lines
process.chdir(process.argv[2] ?? ".");
const root = pathToFileURL(process.cwd() + "/");
const { fixture } = await import(new URL("tests/fixture85.mjs", root));
const { api } = await import(new URL("nexus/api.mjs", root));
const { measureBinding } = await import(new URL("nexus/diagnostic.mjs", root));

const [users, questions] = (process.argv[3] ?? "1000x52")
  .split("x")
  .map(Number);
const mode = process.argv[4] ?? "targeted";
const concurrency = Number(process.env.CONCURRENCY ?? 512);
const timeout = Number(process.env.TIMEOUT_SECONDS ?? 900);
const age = Number(process.env.SEEN_AGE ?? 0);
assert(
  [users, questions, concurrency, timeout].every(
    (n) => Number.isSafeInteger(n) && n > 0,
  ),
);
assert(users > questions && Number.isInteger(age) && age >= 0 && age < 45);
assert(["all", "targeted"].includes(mode));
const options = {
  users,
  questions,
  mode,
  concurrency,
  seenAge: age,
  rolling: process.env.ROLLING === "1",
  retryViews: process.env.RETRY_VIEWS === "1",
  timeoutSeconds: timeout,
  node: process.version,
  cpu: cpus()[0]?.model,
  scope: compiled
    ? "compiled Worker, local HTTP + Miniflare D1; no live network or sockets"
    : "single process, in-process HTTP handlers, local Miniflare D1; no sockets, human latency or network",
};
const phases = {},
  total = {};
let stage = "fixture";
const suiteStart = performance.now();
const isMain = import.meta.main;
const timer =
  isMain &&
  setTimeout(() => {
    console.log(
      JSON.stringify({
        ...options,
        status: "timeout",
        stage,
        phases,
        total,
        elapsedMs: ms(performance.now() - suiteStart),
      }),
    );
    process.exit(1);
  }, timeout * 1000);
export const secret = uuid() + uuid();
const digest = (token) => createHash("sha256").update(token).digest("hex");
const mac = (value) => createHmac("sha256", secret).update(value).digest("hex");

export async function prepare(db) {
  await migrateD1(db);
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare("insert or replace into secrets values('alias',?)")
    .bind(secret)
    .run();
  await db
    .prepare("update config set v=? where k='metrics_start'")
    .bind(now - 60)
    .run();
  const actors = [];
  // Two statements per chunk of 512 instead of 200,000 D1 statements.
  const insertUser =
    db.prepare(`insert into users(id,created,age,mode,seen,lang,tags,cap)
  select json_extract(value,'$[0]'),?,1,case when key<? then 'ask' else 'answer' end,?,'ja','books',5 from json_each(?)`);
  const insertSession =
    db.prepare(`insert into sessions select json_extract(value,'$[1]'),
  json_extract(value,'$[0]'),? from json_each(?)`);
  let batch = [];
  for (let i = 0; i < users; i += 512) {
    const pairs = [];
    for (let j = i; j < Math.min(users, i + 512); j++) {
      const u = uuid(),
        token = uuid();
      actors.push({ u, token });
      pairs.push([u, digest(token)]);
    }
    const rows = JSON.stringify(pairs);
    batch.push(
      insertUser.bind(now, questions - i, now, rows),
      insertSession.bind(now + timeout + 60, rows),
    );
    if (batch.length >= 16 || actors.length === users) {
      await db.batch(batch);
      batch = [];
    }
  }
  // Keep the initial heartbeat age independent of database construction time.
  const seeded = await db
    .prepare(
      `select count(*) n, sum(mode='ask') askers, sum(mode='answer' and active=1) eligible
 from users join sessions s on s.u=users.id where s.expires>unixepoch()`,
    )
    .first();
  assert.deepEqual(seeded, {
    n: users,
    askers: questions,
    eligible: users - questions,
  });
  await db.prepare("update users set seen=unixepoch()-?").bind(age).run();
  return actors;
}
export async function audit(db) {
  return db
    .prepare(
      `with balances as (select account, sum(delta_micro_emp) micro from ledger_entries group by account)
    select (select count(*) from prompts) prompts,
    (select sum(hits) from request_meter) hits,
    (select count(*) from responses) answers,
    (select count(*) from movements where kind='view_reward') rewards,
    (select count(distinct r) from movements where kind='view_reward') distinctRewards,
    (select count(*) from movements where kind='view_reward' and
      (src<>'mint' or amount<>1000000 or not exists
       (select 1 from responses where id=movements.r and p=movements.p and u=movements.dst))) wrongRecipient,
    (select count(*) from (select p, count(*) n from responses group by p) r where
      (select count(*) from movements m where kind='view_reward' and m.p=r.p)<>min(3,n)) wrongPayout,
    (select sum(delta_micro_emp) from ledger_entries) net,
    (select count(*) from assignments where skip=0) assignments,
    (select sum(available_micro_emp) from wallets) wallets,
    (select min(available_micro_emp) from wallets) low,
    (select count(*) from balances full outer join emp_balance using(account)
        where coalesce(balances.micro,0) <> coalesce(emp_balance.micro,0)) mismatches`,
    )
    .first();
}
const ms = (n) => Math.round(n * 10) / 10;
function latency(samples) {
  if (!samples.length) return null;
  const a = samples.slice().sort((a, b) => a - b);
  return {
    min: ms(a[0]),
    p50: ms(
      (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2,
    ),
    p95: ms(a[Math.ceil(a.length * 0.95) - 1]),
    max: ms(a.at(-1)),
  };
}

function distribution(samples) {
  const histogram = {};
  for (const x of samples) histogram[x] = (histogram[x] ?? 0) + 1;
  const sum = samples.reduce((a, b) => a + b, 0),
    mean = sum / samples.length;
  const deviation = Math.sqrt(
    samples.reduce((s, x) => s + (x - mean) ** 2, 0) / samples.length,
  );
  return { histogram, mean, cv: mean ? deviation / mean : null };
}

async function run(db) {
  stage = "seed";
  const actors = await prepare(db);
  const askers = actors.slice(0, questions),
    answerers = actors.slice(questions);
  const notified = new Set();
  let signals = 0;
  const notices = {
    assigned(id) {
      notified.add(id);
      signals++;
    },
    notify() {},
  };
  const elapsed = () => performance.now() - started;
  async function call(phase, who, path, body, key = uuid(), retries = 0) {
    const meter = compiled ? null : measureBinding(db, "http");
    const endpoint = "https://example.org/api/" + path;
    const init = {
      method: body ? "POST" : "GET",
      headers: {
        cookie: "__Host-ne3xs=" + who.token,
        "X-NE3XS-Client": "1",
        "X-NE3XS-UI": "simple",
        "content-type": "application/json",
        Origin: "https://example.org",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    };
    const response = compiled
      ? await http(endpoint, init)
      : await api(new Request(endpoint, init), {
          DB: meter.DB,
          meterInBatch: true,
          notices,
        });
    const value = await response.json();
    const m = compiled
      ? JSON.parse(response.headers.get("x-lab-d1"))
      : meter.report();
    assert(m.complete, phase + " D1 measurement incomplete");
    for (const out of [(phases[phase] ??= {}), total]) {
      out.requests = (out.requests ?? 0) + 1;
      if (compiled)
        out.responseBodyBytes = (out.responseBodyBytes ?? 0) + response.bodyBytes;
      for (const key of ["calls", "statements", "rowsRead", "rowsWritten"])
        if (key in m) out[key] = (out[key] ?? 0) + m[key];
    }
    if (
      options.retryViews && path === "viewed" && response.status === 429 &&
      value.error === "QUEUE_SATURATED" && value.limitReason === "write" &&
      retries < 5
    ) {
      // Preserve the original command and receipt order. Count every
      // rejected request, including DB cost and elapsed time, before retry.
      const wait = 60000 - (Date.now() % 60000) + 50;
      phases.viewed.writeThrottles = (phases.viewed.writeThrottles ?? 0) + 1;
      await new Promise(resolve => setTimeout(resolve, wait));
      return call(phase, who, path, body, key, retries + 1);
    }
    assert.equal(
      response.status,
      200,
      phase + " " + response.status + " " + (value.error ?? ""),
    );
    if (path === "sync/events") {
      assert.equal(value.local, mac("local:" + who.u), "cross-account sync");
      assert.equal(
        value.tabScope,
        mac("tabs:" + digest(who.token)),
        "cross-session sync",
      );
    }
    return value;
  }

  stage = "prompt";
  const seedMs = ms(performance.now() - suiteStart);
  const started = performance.now();
  const sent = await Promise.all(
    askers.map((who, i) =>
      call("prompt", who, "prompt", {
        body: "おすすめの本は？ " + i,
        lang: "ja",
        context: [],
        tag: "books",
        kind: "adaptive",
        n: 3,
        priority: 0,
        bounty: 0,
        days: 1,
        fee: 0,
      }),
    ),
  );
  const routedMs = ms(elapsed());
  const ids = new Set(sent.map((p) => p.id));
  const first = new Map(),
    accepted = new Set(),
    arrival = new Map();

  if (compiled && mode === "targeted") {
    const oracle = await db
      .prepare("select distinct u from assignments where skip=0")
      .all();
    for (const { u } of oracle.results) notified.add(u);
  }
  const initiallyNotified = compiled ? null : notified.size,
    initialSignals = compiled ? null : signals;
  const poll =
    mode === "targeted"
      ? answerers.filter((w) => notified.has(w.u))
      : answerers;
  if (mode === "targeted") assert.equal(poll.length, notified.size);
  const deliveriesByUser = [],
    deliveryTimes = [],
    syncTimes = [];
  const counts = new Map(sent.map((p) => [p.id, 0]));
  stage = "receive/reply";
  async function syncOne(who, i) {
    const before = elapsed();
    const { prompts } = await call("receive", who, "sync/events");
    const time = elapsed();
    syncTimes.push(time - before);
    assert(prompts.every((p) => ids.has(p.id)));
    deliveriesByUser.push(prompts.length);
    if (prompts.length) deliveryTimes.push(time);
    for (const p of prompts) if (!arrival.has(p.id)) arrival.set(p.id, time);
    if (prompts.length) {
      const p = prompts[0].id;
      const reply = await call("reply", who, "reply", {
        p,
        body: "おすすめです " + i,
        ask: 0,
      });
      if (!first.has(p)) first.set(p, elapsed());
      accepted.add(reply.id);
      counts.set(p, counts.get(p) + 1);
    }
    if (process.env.PROGRESS && syncTimes.length % 5000 === 0)
      console.error({
        syncs: syncTimes.length,
        answers: accepted.size,
        elapsedMs: ms(elapsed()),
      });
  }
  if (options.rolling) {
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, poll.length) }, async () => {
        while (next < poll.length) {
          const i = next++;
          await syncOne(poll[i], i);
        }
      }),
    );
  } else {
    for (let start = 0; start < poll.length; start += concurrency)
      await Promise.all(
        poll
          .slice(start, start + concurrency)
          .map((w, j) => syncOne(w, start + j)),
      );
  }
  stage = "collect/viewed";
  const replyPhaseMs = ms(elapsed());
  const received = new Set();
  await Promise.all(
    askers.map(async (who, i) => {
      const { replies } = await call("collect", who, "sync/events");
      for (const r of replies) {
        assert.equal(r.p, sent[i].id);
        assert(!received.has(r.id), "duplicate visible answer");
        received.add(r.id);
      }
      for (let j = 0; j < replies.length; j += 12) {
        const [r, ...also] = replies.slice(j, j + 12).map((x) => x.id);
        await call("viewed", who, "viewed", also.length ? { r, also } : { r });
      }
    }),
  );
  const doneMs = ms(elapsed());
  stage = "audit";
  const emp = await audit(db);
  assert(total.statements > 0 && total.rowsWritten > 0, "D1 observer missing");
  assert.equal(emp.hits, total.requests);
  assert.equal(syncTimes.length, poll.length);
  assert.equal(ids.size, questions);
  assert.equal(emp.prompts, questions);
  assert.equal(accepted.size, deliveryTimes.length);
  assert.equal(emp.answers, accepted.size);
  assert.deepEqual(received, accepted);
  assert.equal(emp.rewards, emp.distinctRewards);
  assert.equal(emp.wallets, emp.rewards * 1e6);
  assert.equal(emp.wrongRecipient, 0);
  assert.equal(emp.wrongPayout, 0);
  assert.equal(emp.net ?? 0, 0);
  assert.equal(emp.mismatches, 0);
  assert(emp.low >= 0);

  return {
    ...options,
    status: "ok",
    seedMs,
    routedMs,
    initiallyNotified,
    initialSignals,
    signals: compiled ? null : signals,
    polled: poll.length,
    syncMs: latency(syncTimes),
    noDelivery: questions - arrival.size,
    firstDeliveryMs: latency([...arrival.values()]),
    deliveries: deliveriesByUser.reduce((a, b) => a + b, 0),
    recipients: deliveryTimes.length,
    deliveriesPerPolledUser: distribution(deliveriesByUser),
    deliveryMs: latency(deliveryTimes),
    answers: received.size,
    unanswered: questions - first.size,
    unansweredRate: (questions - first.size) / questions,
    answersPerQuestion: distribution([...counts.values()]),
    firstReplyMs: latency([...first.values()]),
    answeredWithin1s: [...first.values()].filter((t) => t <= 1000).length,
    replyPhaseMs,
    doneMs,
    total,
    phases,
    emp,
  };
}
let db, mf, http;
if (isMain) {
  ({ db, mf } = await (compiled ? workerFixture : fixture)(checkpoint));
  http = compiled ? await localHttp(mf) : null;
  try {
    const result = await run(db);
    console.log(JSON.stringify(result));
  } catch (e) {
    console.log(
      JSON.stringify({
        ...options,
        status: "failed",
        stage,
        phases,
        total,
        elapsedMs: ms(performance.now() - suiteStart),
      }),
    );
    throw e;
  } finally {
    clearTimeout(timer);
    await mf.dispose();
  }
}
