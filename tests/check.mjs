import {
  api,
  reward,
  tokens,
  mac,
  demand,
  quote,
  score,
} from "../nexus/api.mjs";
import { database } from "./db.mjs";
import { checkpoint, migrateSQLite } from "./qa/schema.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
import { windowFor } from "../nexus/context.mjs";
let transcript = [];
for (let i = 1; i <= 24; i++) {
  const w = windowFor(transcript, "Q" + i, "A" + i);
  transcript = w.items;
  assert.equal(w.trimmed, i > 16);
  assert.equal(transcript[0], "Q1");
  assert.equal(transcript.at(-1), "A" + i);
  assert.ok(transcript.length <= 32);
}
assert.equal(transcript[2], "Q10");
const big = windowFor(
  ["予算" + "猫".repeat(5998), "🐈".repeat(3000)],
  "質問".repeat(3000),
  "応答".repeat(3000),
);
assert.ok(
  big.trimmed &&
    Buffer.byteLength(big.items.join("")) <= 32768 &&
    !big.items.join("").includes("�"),
);
assert.equal(big.items.length, 4);
console.log("Context limits, anchor, rolling pairs and UTF-8 OK");
const DB = migrateSQLite(database(null, checkpoint)),
  q = (s) => DB.raw.prepare(s),
  M = 1e6,
  now = Math.floor(Date.now() / 1000);
const persons = [];
for (let i = 0; i < 4; i++) {
  const u = id(),
    token = id();
  persons.push({ u, token });
  q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
    u,
    i === 3 ? now : now - 200000,
    i === 1 ? "answer" : "ask",
    0,
  );
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  // c has exactly ten paid posts for the twenty-way race. d funds one
  // isolated prompt and six cursor events at the same 3 EMP price.
  q("insert into movements values(?,'mint',?,?,'grant',null,null,?,null)").run(
    id(),
    u,
    [10, 10, 30, 21][i] * M,
    now,
  );
}
const [a, b, c, d] = persons;
let pressure = 0;
async function call(
  who,
  path,
  body,
  key = id(),
  origin = "https://ne3xs.com",
) {
  let r = await api(
    new Request("https://ne3xs.com/api/" + path, {
      headers: {
        cookie: "__Host-ne3xs=" + who.token,
        "X-NE3XS-Client": "1",
        "content-type": "application/json",
        Origin: origin,
        "Idempotency-Key": key,
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    }),
    { DB, pressure },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = (w) => call(w, "sync/events");
assert.equal((await sync(a)).transferUnlocked, true);
assert.equal((await sync(d)).transferUnlocked, false);
assert.equal((await call(a, "avatar", { icon: 2 })).status, 404);
assert.ok(!("icon" in (await sync(a))));
const p = {
  body: "Example",
  lang: "ja",
  context: [],
  tag: "",
  n: 3,
  kind: "adaptive",
  priority: 0,
  bounty: 0,
  days: 1,
  fee: 3,
};
for (let [s, n] of [
  ["Hello world! This is a test.", 6],
  ["こんにちは、世界！テストです。", 10],
  ["NE3XSのAdaptive Parallel Routerを設計する。", 12],
])
  assert.equal(tokens(s), n);
for (let [t, r, d, n] of [
  [60, 4, 1, 6594976],
  [240, 5, 1, 13788898],
  [1000, 5, 1.5, 34303106],
  [4000, 5, 2, 50000000],
  [120, 4, 0.5, 4218070],
])
  assert.equal(reward(t, r, d), n);
assert.deepEqual(
  [0, 1, 2, 6, 8].map((n) => demand(n, 2)),
  [0.5, 0.75, 1, 2, 2],
);
assert.notEqual(await mac("a", "b"), await mac("a", "c"));
assert.equal(quote({ ...p, context: Array(33).fill("a") }), 3);
assert.ok(
  score(
    {
      tags: "science",
      count: 0,
      total: 0,
      answered: 0,
      received: 0,
      busy: 0,
      cap: 1,
    },
    "science",
  ) > 0.7,
);
console.log("token 3 / reward 5 / demand / alias / price / score OK");
assert.equal(
  (await call(c, "options", { kind: "signup", age: false })).status,
  403,
);
assert.equal(
  (
    await call(
      c,
      "options",
      { kind: "signup", age: true },
      id(),
      "https://bad.invalid",
    )
  ).status,
  403,
);
assert.equal((await call(c, "rtc/signal", {})).status, 403);
// The v83 fixture expected new manual bounties, follow-ups and ratings.
// The current contract rejects creation, but still supports stored history.
const invalid = { status: 400, error: "INVALID_INPUT" };
assert.deepEqual(await call(d, "prompt", { ...p, bounty: 1 }), invalid);
assert.deepEqual(await call(a, "prompt", { ...p, bounty: 3 }), invalid);
assert.deepEqual(await call(d, "prompt", { ...p, maxSpend: 4 }), {
  status: 403,
  error: "TRANSFER_LOCKED",
});
assert.equal(q("select count(*) n from prompts").get().n, 0);
assert.equal(
  q("select count(*) n from movements where src!='mint'").get().n,
  0,
);
assert.equal(
  (
    await call(c, "prompt", {
      ...p,
      context: Array(20).fill("界".repeat(1500)),
    })
  ).status,
  400,
);
const key = id(),
  funded = { ...p, maxSpend: 6 };
const first = await call(a, "prompt", funded, key);
assert.equal(first.status, 200);
assert.deepEqual(await call(a, "prompt", funded, key), first);
assert.deepEqual(await call(a, "prompt", p, key), {
  status: 409,
  error: "KEY_CONFLICT",
});
assert.equal(
  q("select count(*) n from movements where src=? and p=?").get(a.u, first.id)
    .n,
  2,
);
let s = await sync(b);
assert.equal(s.prompts[0].id, first.id);
assert.equal((await sync(c)).prompts.length, 0);
const reply = { p: first.id, body: "Here is a substantial response!", ask: 0 };
assert.deepEqual(await call(b, "reply", { ...reply, ask: 1 }), invalid);
assert.equal((await call(c, "reply", reply)).status, 404);
assert.equal((await call(b, "reply", reply)).status, 200);
assert.equal((await call(b, "reply", reply)).status, 409);
let ask = await sync(a),
  r = ask.replies[0].id;
assert.deepEqual(Object.keys(ask.replies[0]).sort(), [
  "body",
  "id",
  "mine",
  "p",
  "tipped",
]);

for (const action of ["invite", "join", "accept", "ack", "describe", "end"])
  assert.equal((await call(a, "rtc/" + action, { r })).status, 403);
assert.equal((await call(b, "rtc/list?p=" + first.id)).status, 403);
assert.equal(
  q("select count(*) n from sqlite_master where name='peer_links'").get().n,
  1,
);
assert.ok(!JSON.stringify(ask).includes(b.u));
assert.equal(ask.reserved, 3 * M);
const follow = {
  ...p,
  body: "How did that work?",
  follow: r,
  parent: first.id,
};
assert.deepEqual(await call(c, "prompt", follow), invalid);
assert.deepEqual(await call(a, "prompt", follow), invalid);
assert.equal(
  (await call(a, "prompt", { ...follow, kind: "unicast", n: 1 })).status,
  400,
);
assert.equal(
  (await call(a, "prompt", { ...follow, context: ["unexpected"] })).status,
  400,
);
const recipients = (child) =>
  q("select u from assignments where p=? and skip=0 order by rowid")
    .all(child)
    .map((row) => row.u);
const closeChild = async (child) =>
  assert.equal((await call(a, "close", { p: child })).status, 200);
// Reconstruct pre-retirement records directly in the isolated DB. Only the
// normal API sync may choose recipients, respecting current mode and blocks.
async function retainedFollow({
  body = follow.body,
  context = [p.body, reply.body],
  preferred = b,
  authors = [b.u],
  parent = first.id,
} = {}) {
  const child = id();
  q(
    "insert into prompts values(?,?,?,?,'ja','','adaptive',10,0,unixepoch(),unixepoch()+600,0)",
  ).run(child, a.u, body, JSON.stringify(context));
  q("insert into follow_routes values(?,?)").run(child, preferred.u);
  q("insert into follow_context values(?,?,0)").run(
    child,
    JSON.stringify(authors),
  );
  q("insert into branches values(?,?,?)").run(child, parent, a.u);
  q("update users set seen=0 where id=?").run(a.u);
  assert.equal((await sync(a)).status, 200);
  return { id: child };
}
q("update users set seen=? where id=?").run(now - 60, b.u);
const queued = await retainedFollow();
assert.deepEqual(recipients(queued.id), []);
q("update users set mode='answer',seen=0 where id=?").run(c.u);
await sync(c);
assert.deepEqual(recipients(queued.id), [c.u]);
await closeChild(queued.id);
const offline = await retainedFollow();
assert.deepEqual(recipients(offline.id), [c.u]);
await closeChild(offline.id);
q("update users set seen=unixepoch() where id=?").run(b.u);
const again = await retainedFollow();
// Replay an existing receipt using the validated schema's field order.
const receipt = { ok: true, id: again.id },
  fk = id();
const oldBody = {
  body: follow.body,
  context: [],
  parent: first.id,
  follow: r,
  lang: "ja",
  tag: "",
  kind: "adaptive",
  n: 3,
  priority: 0,
  days: 1,
  bounty: 0,
};
q("insert into idempotency_keys values(?,?,?,?,unixepoch())").run(
  a.u,
  fk,
  createHash("sha256")
    .update("prompt" + JSON.stringify(oldBody))
    .digest("hex"),
  JSON.stringify(receipt),
);
const beforeReplay = q("select count(*) n from prompts").get().n;
assert.deepEqual(await call(a, "prompt", oldBody, fk), {
  ...receipt,
  status: 200,
});
assert.equal(q("select count(*) n from prompts").get().n, beforeReplay);
assert.deepEqual(await call(a, "prompt", oldBody), invalid);
assert.deepEqual(recipients(again.id), [b.u, c.u]);
for (const account of [b, c]) {
  const result = await sync(account),
    delivered = result.prompts.find((x) => x.id === again.id);
  assert.equal(delivered.kind, "adaptive");
  assert.equal(delivered.continuation, 1);
  assert.equal(delivered.returningToMe, +(account === b));
  assert.deepEqual(JSON.parse(delivered.context), [p.body, reply.body]);
  assert.equal(delivered.delivered, 1);
  assert.ok(!JSON.stringify(result).includes(b.u));
  assert.equal(
    (
      await call(account, "reply", {
        ...reply,
        body: account === b ? "sibling" : "chosen",
        p: again.id,
      })
    ).status,
    200,
  );
}
const answers = (await sync(a)).replies.filter((r) => r.p === again.id);
assert.equal(answers.length, 2);
assert.ok(answers.every((x) => !("previousRespondent" in x)));
assert.ok(!JSON.stringify(answers).includes(b.u));
assert.equal((await call(d, "reply", { ...reply, p: again.id })).status, 404);
q("update users set mode='answer',seen=0 where id=?").run(d.u);
await sync(d);
assert.equal(recipients(again.id).length, 2);
const selected = answers.find((x) => x.body === "chosen");
const inherited = {
  body: "Third",
  parent: again.id,
  preferred: c,
  authors: [b.u, c.u],
  context: [p.body, reply.body, follow.body, selected.body],
};
const other = await retainedFollow(inherited);
const received = (await sync(d)).prompts.find((x) => x.id === other.id);
assert.deepEqual(JSON.parse(received.context), [
  p.body,
  reply.body,
  follow.body,
  selected.body,
]);
assert.equal(received.trimmed, 0);
assert.equal(recipients(other.id)[0], c.u);
assert.equal(
  (await sync(a)).prompts.find((x) => x.id === other.id).parent,
  again.id,
);
await closeChild(other.id);
q("insert into blocks values(?,?)").run(b.u, a.u);
assert.deepEqual(
  await call(a, "prompt", {
    ...follow,
    body: "Blocked source",
    parent: again.id,
    follow: selected.id,
    inherit: true,
  }),
  invalid,
);
q("delete from blocks where u=? and v=?").run(b.u, a.u);
q("insert into blocks values(?,?)").run(b.u, d.u);
const protectedChild = await retainedFollow({ ...inherited, body: "Separate" });
assert.ok(recipients(protectedChild.id).includes(c.u));
assert.ok(!recipients(protectedChild.id).includes(d.u));
q("delete from blocks where u=? and v=?").run(b.u, d.u);
await closeChild(protectedChild.id);
console.log("Selected branch, late recipient and inherited block OK");
await closeChild(again.id);
q("insert into blocks values(?,?)").run(b.u, c.u);
const skipped = await retainedFollow();
assert.deepEqual(recipients(skipped.id), [b.u, d.u]);
q("delete from blocks where u=? and v=?").run(b.u, c.u);
assert.equal((await call(b, "skip", { p: skipped.id })).status, 200);
assert.ok(!(await sync(b)).prompts.some((x) => x.id === skipped.id));
assert.deepEqual(recipients(skipped.id), [d.u, c.u]);
await closeChild(skipped.id);
q("insert into blocks values(?,?)").run(b.u, a.u);
assert.deepEqual(await call(a, "prompt", follow), invalid);
q("delete from blocks where u=? and v=?").run(b.u, a.u);
q("update users set mode='ask' where id in (?,?)").run(c.u, d.u);
console.log(
  "Adaptive follow-up, priority, parallel replies, context, replay, queue, offline fallback, early stop, legacy rejection, skip and blocks OK",
);

// Even beyond the router's 64-candidate sample, the prior answerer must win a slot.
const extra = Array.from({ length: 70 }, () => id());
for (const user of extra)
  q(
    "insert into users(id,created,age,mode,seen) values(?,?,1,'answer',unixepoch())",
  ).run(user, now);
q("update users set seen=unixepoch() where id=?").run(b.u);
const crowded = await retainedFollow();
assert.equal(recipients(crowded.id).length, 3);
assert.equal(recipients(crowded.id)[0], b.u);
await closeChild(crowded.id);
for (const user of extra)
  q("update users set mode='idle' where id=?").run(user);
console.log("Prior respondent wins first of three slots in a 71-person pool");
let ratings = await Promise.all(
  Array.from({ length: 10 }, () => call(a, "rate", { r, q: 5 })),
);
for (const outcome of ratings)
  assert.deepEqual(outcome, { status: 404, error: "NOT_FOUND" });
assert.equal(q("select rating from responses where id=?").get(r).rating, null);
assert.equal(
  q("select count(*) n from movements where kind in ('mine','shortage')").get()
    .n,
  0,
);
assert.equal((await call(a, "release", { r, amount: 2 })).status, 409);
assert.equal((await sync(a)).reserved, 3 * M);
assert.equal((await call(a, "close", { p: first.id })).status, 200);
assert.equal((await sync(a)).reserved, 0);
assert.equal((await sync(a)).balance, 7 * M);
assert.deepEqual(
  await call(c, "prompt", { ...p, kind: "multicast", n: 4 }),
  invalid,
);
const spends = await Promise.all(
  Array.from({ length: 20 }, () => call(c, "prompt", p)),
);
// Remaining standard quotes become stale once the free threshold is crossed.
assert.equal(spends.filter(v=>v.status===200).length,10);
assert.equal(
  spends.filter((v) => v.status === 409 && v.error === "PRICE_CHANGED")
    .length,
  10,
);
assert.equal(
  q(
    "select count(*) n from movements where kind='question' and src=? and amount=?",
  ).get(c.u, 3 * M).n,
  10,
);
assert.equal(spends.filter((v) => v.ok).length, 10);
assert.equal((await sync(c)).balance, 0);
assert.equal(
  q(
    "select count(*) n from wallets where available_micro_emp<0 or reserved_micro_emp<0",
  ).get().n,
  0,
);
assert.equal(
  q(
    "select tx_id from ledger_entries group by tx_id having sum(delta_micro_emp)!=0",
  ).all().length,
  0,
);
assert.throws(() => q("delete from movements").run());
console.log(
  "age/origin/disabled legacy RTC/transfer gate/bytes/isolation/replay/response/10 retired ratings/escrow/refund/20 spends/zero-sum/immutability OK",
);
import { readFileSync } from "node:fs";
let audits = readFileSync("tests/audit.sql", "utf8")
  .trim()
  .split("\n")
  .map((s) => q(s).all());
assert.deepEqual(
  audits.slice(0, 5).map((x) => x.length),
  [0, 0, 0, 0, 73],
);
assert.deepEqual(
  audits[4].map((t) => t.name),
  [
    "balance",
    "clear_bonus_assignment",
    "clear_bonus_skip",
    "commit_extra",
    "commit_priority",
    "credit_waiter",
    "daily_active",
    "daily_answer",
    "daily_engagement",
    "daily_join",
    "daily_question",
    "delivery_charge",
    "emp_delta",
    "emp_forget",
    "first_changed",
    "first_created",
    "first_offered",
    "first_skipped",
    "funded_bonus",
    "immutable_audit",
    "immutable_d",
    "immutable_rating",
    "immutable_u",
    "market_assignments_delete",
    "market_assignments_insert",
    "market_assignments_update",
    "market_prompts_delete",
    "market_prompts_insert",
    "market_prompts_update",
    "market_responses_delete",
    "market_responses_insert",
    "market_users_delete",
    "market_users_insert",
    "market_users_update",
    "no_delete_audit",
    "opinion_claim",
    "opinion_done",
    "opinion_notify",
    "opinion_retry",
    "opinion_stop",
    "queue_ceiling",
    "quiet_events_delete",
    "quiet_events_insert",
    "quiet_events_update",
    "quiet_sessions_delete",
    "quiet_sessions_insert",
    "quiet_sessions_update",
    "quiet_users_delete",
    "quiet_users_insert",
    "quiet_users_update",
    "remember_question",
    "retain_first_question",
    "routing_clear",
    "routing_redact",
    "routing_refresh_0",
    "routing_refresh_1",
    "routing_refresh_2",
    "routing_refresh_3",
    "routing_refresh_4",
    "routing_refresh_5",
    "start_view_awards",
    "stream_ask",
    "stream_assigned",
    "stream_block",
    "stream_close",
    "stream_erase",
    "stream_key_added",
    "stream_key_removed",
    "stream_money",
    "stream_rating",
    "stream_reply",
    "stream_skipped",
    "stream_unblock",
  ],
);
assert.ok(audits[5][0].db_bytes < 7 * 1024 ** 3);
console.log(
  "SQLite audits",
  audits.map((x) => x.length),
  audits[5][0],
);
const baseMode = { cap: 3, lang: ["ja"], tags: "science" };
await call(a, "mode", { ...baseMode, mode: "answer" });
await call(b, "mode", { ...baseMode, mode: "ask" });
// Clear unrelated capacity consumers by closing the test questions as their author.
for (let v of spends.filter((v) => v.ok))
  assert.ok((await call(c, "close", { p: v.id })).ok);
// A pre-policy escrow can still be released, even though the API rejects
// creation of a new bounty. Seed only old records and their ledger debit.
function legacyEscrow(owner, recipient, amount) {
  const question = id();
  q(
    "insert into prompts values(?,?,?,'[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)",
  ).run(question, owner.u, "Old escrow");
  q("insert into assignments values(?,?,?,unixepoch(),0)").run(
    question,
    recipient.u,
    "Human #ABCD",
  );
  q("insert into movements values(?,?,?,?,'reserve',?,null,unixepoch(),?)").run(
    id(),
    owner.u,
    "esc:" + question,
    amount * M,
    question,
    owner.u,
  );
  return question;
}
const prior = legacyEscrow(a, b, 3);
const oldReply = await call(b, "reply", { ...reply, p: prior });
assert.equal(oldReply.status, 200);
assert.equal(
  (await call(a, "release", { r: oldReply.id, amount: 2 })).status,
  200,
);
assert.equal((await sync(a)).reserved, M);
assert.ok((await call(a, "close", { p: prior })).ok);
assert.equal((await sync(a)).reserved, 0);
assert.equal((await sync(a)).balance, 5 * M);
const second = { id: legacyEscrow(b, a, 5) };
assert.ok((await sync(a)).prompts.some((x) => x.id === second.id));
assert.ok((await call(a, "reply", { ...reply, p: second.id })).ok);
const reverse = (await sync(b)).replies.find((x) => x.p === second.id).id;
let bidir = await Promise.all([
  call(a, "tip", { r, amount: 1 }),
  call(b, "tip", { r: reverse, amount: 1 }),
]);
assert.deepEqual(
  bidir.map((x) => x.status),
  [200, 200],
);
let settle = await Promise.all([
  call(b, "release", { r: reverse, amount: 5 }),
  call(b, "close", { p: second.id }),
]);
assert.ok(settle[1].ok);
assert.ok([200, 409].includes(settle[0].status));
assert.equal((await sync(b)).reserved, 0);
const settled = q("select kind,dst,amount from movements where src=?").all(
  "esc:" + second.id,
);
assert.equal(settled.length, 1);
assert.equal(settled[0].amount, 5 * M);
assert.equal(settled[0].kind, settle[0].status === 200 ? "release" : "refund");
assert.equal(settled[0].dst, settle[0].status === 200 ? a.u : b.u);
assert.deepEqual(
  await call(a, "prompt", {
    ...p,
    context: [reply.body],
    parent: first.id,
  }),
  invalid,
);
assert.deepEqual(await call(c, "prompt", { ...p, parent: first.id }), invalid);
assert.ok((await call(a, "block", { p: first.id, r })).ok);
assert.equal((await call(a, "blocks")).blocks.length, 1);
assert.ok((await call(a, "report", { p: first.id, r, reason: "test" })).ok);
assert.equal(
  q(
    "select count(*) n from reports join audit_logs on ref=reports.id where action='report'",
  ).get().n,
  1,
);
assert.equal((await call(b, "admin")).status, 404);
assert.equal(
  (await sync(b)).prompts.some((x) => x.id === first.id),
  false,
);
assert.equal(
  q(
    "select tx_id from ledger_entries group by tx_id having sum(delta_micro_emp)!=0",
  ).all().length,
  0,
);
console.log(
  "Reversed roles, tips, escrow race, context parent, block and report, audit isolation OK",
);
// Force only the synthetic users' last-seen/lease timestamps, never change balances.
q("update users set mode='idle'").run();
q("update users set mode='answer',seen=? where id=?").run(now - 46, c.u);
const isolated = (await call(d, "prompt", p)).id;
assert.ok(isolated);
q("update users set seen=0 where id=?").run(d.u);
await sync(d);
assert.equal(
  q("select count(*) n from assignments where p=?").get(isolated).n,
  0,
);
// Observe committed leases in the database, independent of the adapter
// fetching the RETURNING row through first() or all().
q("update config set v=0 where k='gc'").run();
q("update users set seen=0").run();
DB.raw.exec(`
  create temp table lease_acquired(deadline integer);
  create temp trigger observe_gc after update of v on config
  when new.k='gc' and new.v>old.v
  begin insert into lease_acquired values(new.v); end;
`);
const contenders = await Promise.all(Array.from({ length: 10 }, () => sync(d)));
assert.ok(contenders.every((result) => result.status === 200));
assert.equal(q("select count(*) n from lease_acquired").get().n, 1);
assert.ok(q("select deadline from lease_acquired").get().deadline > now);
DB.raw.exec("drop trigger observe_gc; drop table lease_acquired;");
let last = (await sync(d)).events.at(-1).id;
const batch = await Promise.all(
  Array.from({ length: 6 }, () => call(d, "prompt", p)),
);
assert.ok(batch.every((result) => result.status === 200));
let delta = (await call(d, "sync/events?cursor=" + last)).events;
assert.equal(delta.length, 6);
for (let ev of delta) {
  assert.ok(ev.id > last);
  last = ev.id;
}
assert.equal((await call(d, "sync/events?cursor=" + last)).events.length, 0);
console.log(
  "45s presence, ten GC contenders, ordered cursor and empty replay OK",
);
// Eight historical ratings cannot be overwritten or mined by new API calls.
for (let j = 0; j < 4; j++)
  for (let [source, dest] of [
    [c, d],
    [d, c],
  ]) {
    let pid = id(),
      rid = id();
    q("insert into prompts values(?,?,?,'[]','ja','','unicast',1,0,?,?,0)").run(
      pid,
      source.u,
      "test",
      now,
      now + 3600,
    );
    q("insert into assignments values(?,?,'Human #ABCD',?,0)").run(
      pid,
      dest.u,
      now,
    );
    q("insert into responses values(?,?,?,?,?,5,0)").run(
      rid,
      pid,
      dest.u,
      "Synthetic substantial text for a reply",
      now,
    );
    assert.deepEqual(await call(source, "rate", { r: rid, q: 1 }), {
      status: 404,
      error: "NOT_FOUND",
    });
    assert.equal(
      q("select rating from responses where id=?").get(rid).rating,
      5,
    );
    assert.equal(q("select count(*) n from movements where r=?").get(rid).n, 0);
  }
console.log(
  "Historical ratings remain unchanged and rejected retries issue no EMP",
);

// Four older questions whose author blocked every eligible recipient.
q("update users set mode='idle'").run();
q("update prompts set closed=1").run();
const team = [];
for (let i = 0; i < 11; i++) {
  const u = id(),
    token = id();
  team.push({ u, token });
  q(
    "insert into users(id,created,age,mode,seen) values(?,?,1,'answer',unixepoch())",
  ).run(u, now);
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  q("insert into blocks values(?,?)").run(c.u, u);
}
const focus = id();
for (let i = 0; i < 5; i++)
  q(
    "insert into prompts values(?,?,'route','[]','ja','','adaptive',10,0,unixepoch()-?,unixepoch()+600,0)",
  ).run(i === 4 ? focus : id(), i === 4 ? a.u : c.u, 4 - i);
const occupancy = () =>
  q("select count(*) n from assignments where p=? and skip=0").get(focus).n;
for (const [elapsed, expected] of [
  [0, 3],
  [15, 6],
  [45, 10],
]) {
  q("update prompts set created=unixepoch()-? where id=?").run(elapsed, focus);
  q("update users set seen=0 where id=?").run(d.u);
  assert.equal((await sync(d)).status, 200);
  assert.equal(occupancy(), expected);
}
const chosen = team.find((x) =>
  q("select 1 from assignments where p=? and u=?").get(focus, x.u),
);
// Force the last eligible responder's first four HMAC digits to be occupied.
// Skipped aliases remain reserved so a new person is never confused with an old one.
const spare = team.find(
  (x) => !q("select 1 from assignments where p=? and u=?").get(focus, x.u),
);
const seed = q("select v from secrets where k='alias'").get().v;
const collision =
  "Human #" +
  (await mac(seed, focus + ":" + spare.u)).slice(0, 4).toUpperCase();
if (!q("select u from assignments where p=? and alias=?").get(focus, collision))
  q("update assignments set alias=? where p=? and u=?").run(
    collision,
    focus,
    chosen.u,
  );
assert.equal((await call(chosen, "skip", { p: focus })).status, 200);
assert.equal(occupancy(), 10);
const retryAlias = q("select alias from assignments where p=? and u=?").get(
  focus,
  spare.u,
).alias;
assert.notEqual(retryAlias, collision);
assert.match(retryAlias, /^Human #[0-9A-F]{4}$/);
assert.equal(
  q("select skip from assignments where p=? and u=?").get(focus, chosen.u).skip,
  1,
);
console.log(
  "Blocked head bypass, 3/6/10 at 0/15/45s and immediate skip replacement OK",
);
DB.raw.close();
