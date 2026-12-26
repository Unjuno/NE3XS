// Local, isolated API + Miniflare D1. From repo root:
// node tests/qa/routing.mjs . 4 104 104x20
// <project> <users>[x<simultaneous free questions>] ...; repeat sizes for fresh trials.
// No human thinking time, network, rendering, socket, or production data.
// Every answerer syncs once after submission, then submits one reply to their
// top delivered question immediately. firstReplyMs measures prompt dispatch
// start to HTTP reply receipt for the earliest committed response per answered
// question. Each asker's final sync and view receipts follow all reply commits.
// D1 counters include all route calls (including rate limiting and metering),
// excluding migrations, seeded accounts/sessions and the final audit.
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { checkpoint, migrateD1 } from "./schema.mjs";
import { pathToFileURL } from "node:url";
import { cpus } from "node:os";
console.info = console.error; // reserve stdout for JSON Lines
process.chdir(process.argv[2] ?? ".");
const root = pathToFileURL(process.cwd() + "/");
const { fixture } = await import(new URL("tests/fixture85.mjs", root));
const { api } = await import(new URL("nexus/api.mjs", root));
const { measureBinding } = await import(new URL("nexus/diagnostic.mjs", root));

async function prepare(db, users, questions) {
  await migrateD1(db);
  const now = Math.floor(Date.now() / 1000);
  const actors = Array.from({ length: users }, () => ({
    u: uuid(),
    token: uuid(),
  }));
  const statements = actors.flatMap(({ u, token }, i) => [
    db
      .prepare(
        "insert into users(id,created,age,mode,seen,lang,tags,cap) values(?,?,1,?,?,?,?,5)",
      )
      .bind(u, now, i < questions ? "ask" : "answer", now, "ja", "books"),
    db
      .prepare("insert into sessions values(?,?,?)")
      .bind(createHash("sha256").update(token).digest("hex"), u, now + 600),
  ]);
  statements.push(
    db
      .prepare("insert or ignore into secrets values('alias',?)")
      .bind(uuid() + uuid()),
  );
  for (let i = 0; i < statements.length; i += 50)
    await db.batch(statements.slice(i, i + 50));
  // Allow controlled comparisons at a heartbeat boundary. The time spent
  // creating the fixture must not decide whether a sweep is due.
  if(process.env.SEEN_AGE!==undefined){
    const age=Number(process.env.SEEN_AGE);
    assert(Number.isInteger(age) && age>=0 && age<=45);
    // daily_active checks OLD.seen against metrics_start. Seed the trigger
    // boundary explicitly for paired tests of an existing or new day record.
    const state = process.env.DAY_ACTIVITY;
    if (state) {
      assert(["new", "existing"].includes(state));
      await db.prepare("update config set v=? where k='metrics_start'")
        .bind(state === "existing" ? now : now - 60).run();
    }
    await db.prepare("update users set seen=unixepoch()-?").bind(age).run();
    if (state) {
      const daily = await db.prepare("select count(*) n from daily_scratch").first();
      assert.equal(daily.n, state === "existing" ? users : 0);
    }
  }
  return actors;
}
async function audit(db) {
  return db
    .prepare(
      `with balances as (select account, sum(delta_micro_emp) micro from ledger_entries group by account)
    select (select count(*) from prompts) prompts,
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
async function run(db, users, questions) {
  const actors = await prepare(db, users, questions);
  const askers = actors.slice(0, questions),
    answerers = actors.slice(questions);
  const phases = {},
    total = {};
  const elapsed = () => performance.now() - started;
  async function call(phase, who, path, body) {
    const meter = measureBinding(db, "http");
    const response = await api(
      new Request("https://example.org/api/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          cookie: "__Host-ne3xs=" + who.token,
          "X-NE3XS-Client": "1",
          "X-NE3XS-UI": "simple",
          "content-type": "application/json",
          Origin: "https://example.org",
          "Idempotency-Key": uuid(),
        },
        body: JSON.stringify(body),
      }),
      { DB: meter.DB, meterInBatch: true },
    );
    const value = await response.json();
    const m = meter.report();
    assert.equal(
      response.status,
      200,
      phase + " " + response.status + " " + JSON.stringify(value),
    );
    assert(m.complete, phase + " D1 measurement incomplete");
    for (const out of [(phases[phase] ??= {}), total]) {
      out.requests = (out.requests ?? 0) + 1;
      for (const key of ["calls", "statements", "rowsRead", "rowsWritten"])
        out[key] = (out[key] ?? 0) + m[key];
    }
    return value;
  }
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
  const delivered = await Promise.all(
    answerers.map(async (who, i) => {
      const { prompts } = await call("receive", who, "sync/events");
      assert(prompts.every((p) => ids.has(p.id)));
      const time = elapsed();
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
      }
      return { prompts, time };
    }),
  );
  const recipients = delivered.filter((x) => x.prompts.length);
  const replyPhaseMs = ms(elapsed());
  const received = new Set(), counts = new Array(questions).fill(0);
  await Promise.all(
    askers.map(async (who, i) => {
      const { replies } = await call("collect", who, "sync/events");
      counts[i] = replies.length;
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
  const emp = await audit(db);
  assert.equal(emp.prompts, questions);
  assert.equal(accepted.size, recipients.length);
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
    users,
    questions,
    noDelivery: questions - arrival.size,
    firstDeliveryMs: latency([...arrival.values()]),
    deliveries: delivered.reduce((n, x) => n + x.prompts.length, 0),
    recipients: recipients.length,
    answers: received.size,
    unanswered: questions - first.size,
    within1s: [...first.values()].filter((n) => n <= 1000).length,
    perQuestion: latency(counts),
    histogram: counts.reduce((a,n) => {a[n]=(a[n]??0)+1;return a},{}),
    maxInbox: Math.max(...delivered.map(x=>x.prompts.length)),
    routedMs,
    deliveryMs: latency(recipients.map((x) => x.time)),
    firstReplyMs: latency([...first.values()]),
    replyPhaseMs,
    doneMs,
    total,
    phases,
    emp,
  };
}
const runs = process.argv.slice(3);
for (const spec of runs.length ? runs : ["4", "104"]) {
  const [users, questions = 1] = spec.split("x").map(Number);
  assert(
    Number.isInteger(users) &&
      Number.isInteger(questions) &&
      users > questions &&
      questions > 0,
  );
  const { db, mf } = await fixture(checkpoint);
  try {
    const result = await run(db, users, questions);
    console.log(
      JSON.stringify({
        node: process.version,
        seenAge: process.env.SEEN_AGE,
        dayActivity: process.env.DAY_ACTIVITY,
        cpu: cpus()[0]?.model,
        ...result,
      }),
    );
  } finally {
    await mf.dispose();
  }
}
