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
const DB = database(),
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
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
  ).run(id(), u, now);
}
const [a, b, c, d] = persons;
let pressure = 0;
async function call(
  who,
  path,
  body,
  key = id(),
  origin = "https://example.org",
) {
  let r = await api(
    new Request("https://example.org/api/" + path, {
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
assert.equal((await call(d, "prompt", { ...p, bounty: 1 })).status, 403);
assert.equal(
  (
    await call(c, "prompt", {
      ...p,
      context: Array(20).fill("界".repeat(1500)),
    })
  ).status,
  400,
);
let key = id(),
  first = await call(a, "prompt", { ...p, bounty: 3 }, key);
assert.equal(first.status, 200);
assert.deepEqual(await call(a, "prompt", { ...p, bounty: 3 }, key), first);
assert.equal((await call(a, "prompt", p, key)).status, 409);
let s = await sync(b);
assert.equal(s.prompts[0].id, first.id);
assert.equal((await sync(c)).prompts.length, 0);
let reply = { p: first.id, body: "Here is a substantial response!", ask: 1 };
assert.equal((await call(c, "reply", reply)).status, 404);
assert.equal((await call(b, "reply", reply)).status, 200);
assert.equal((await call(b, "reply", reply)).status, 409);
let ask = await sync(a),
  r = ask.replies[0].id;
assert.deepEqual(Object.keys(ask.replies[0]).sort(),["body","id","mine","p","tipped"]);

for (const action of ["invite","join","accept","ack","describe","end"]) assert.equal((await call(a,"rtc/"+action,{r})).status,403);
assert.equal((await call(b,"rtc/list?p="+first.id)).status,403);
assert.equal(q("select count(*) n from sqlite_master where name='peer_links'").get().n,1);
assert.ok(!JSON.stringify(ask).includes(b.u));
assert.equal(ask.reserved, 3 * M);
const follow = {
  ...p,
  body: "How did that work?",
  follow: r,
  parent: first.id,
};
assert.equal((await call(c, "prompt", follow)).status, 404);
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
q("update users set seen=? where id=?").run(now - 60, b.u);
const queued = await call(a, "prompt", follow);
assert.equal(queued.status, 200);
assert.deepEqual(recipients(queued.id), []);
q("update users set mode='answer',seen=0 where id=?").run(c.u);
await sync(c);
assert.deepEqual(recipients(queued.id), [c.u]);
await closeChild(queued.id);
const offline = await call(a, "prompt", follow);
assert.deepEqual(recipients(offline.id), [c.u]);
await closeChild(offline.id);
q("update users set seen=unixepoch() where id=?").run(b.u);
const fk = id(),
  again = await call(a, "prompt", follow, fk);
assert.ok(again.ok, JSON.stringify(again));
assert.deepEqual(await call(a, "prompt", follow, fk), again);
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
assert.deepEqual(answers.map((x) => x.previousRespondent).sort(), [0, 1]);
assert.equal((await call(d, "reply", { ...reply, p: again.id })).status, 404);
q("update users set mode='answer',seen=0 where id=?").run(d.u);
await sync(d);
assert.equal(recipients(again.id).length, 2);
const selected = answers.find((x) => !x.previousRespondent);
const other = await call(a, "prompt", {
  ...follow,
  body: "Third",
  parent: again.id,
  follow: selected.id,
  inherit: true,
});
assert.equal(other.status, 200);
const received = (await sync(d)).prompts.find((x) => x.id === other.id);
assert.deepEqual(JSON.parse(received.context), [
  p.body,
  reply.body,
  follow.body,
  selected.body,
]);
assert.equal(received.trimmed, 0);
assert.equal(recipients(other.id)[0], c.u);
await closeChild(other.id);
q("insert into blocks values(?,?)").run(b.u, a.u);
assert.equal(
  (
    await call(a, "prompt", {
      ...follow,
      body: "Blocked source",
      parent: again.id,
      follow: selected.id,
      inherit: true,
    })
  ).status,
  409,
);
q("delete from blocks where u=? and v=?").run(b.u, a.u);
q("insert into blocks values(?,?)").run(b.u, d.u);
const protectedChild = await call(a, "prompt", {
  ...follow,
  body: "Separate",
  parent: again.id,
  follow: selected.id,
  inherit: true,
});
assert.equal(protectedChild.status, 200);
assert.ok(!recipients(protectedChild.id).includes(d.u));
q("delete from blocks where u=? and v=?").run(b.u, d.u);
await closeChild(protectedChild.id);
console.log("Selected branch, late recipient and inherited block OK");
await closeChild(again.id);
q("insert into blocks values(?,?)").run(b.u, c.u);
const skipped = await call(a, "prompt", follow);
assert.deepEqual(recipients(skipped.id), [b.u, d.u]);
q("delete from blocks where u=? and v=?").run(b.u, c.u);
assert.equal((await call(b, "skip", { p: skipped.id })).status, 200);
assert.ok(!(await sync(b)).prompts.some((x) => x.id === skipped.id));
assert.deepEqual(recipients(skipped.id), [d.u, c.u]);
await closeChild(skipped.id);
q("insert into blocks values(?,?)").run(b.u, a.u);
assert.equal((await call(a, "prompt", follow)).status, 404);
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
const crowded = await call(a, "prompt", follow);
assert.equal(recipients(crowded.id).length, 3);
assert.equal(recipients(crowded.id)[0], b.u);
await closeChild(crowded.id);
for (const user of extra)
  q("update users set mode='idle' where id=?").run(user);
console.log("Prior respondent wins first of three slots in a 71-person pool");
let ratings = await Promise.all(
  Array.from({ length: 10 }, () => call(a, "rate", { r, q: 5 })),
);
assert.equal(ratings.filter((x) => x.ok).length, 1);
assert.equal(
  q("select count(*) n from movements where kind in ('mine','shortage')").get().n,
  0,
);
assert.equal((await call(a, "release", { r, amount: 2 })).status, 200);
await call(a, "close", { p: first.id });
assert.equal((await sync(a)).reserved, 0);
assert.equal((await sync(a)).balance, 8 * M);
let spends = await Promise.all(
  Array.from({ length: 20 }, () =>
    call(c, "prompt", { ...p, kind: "multicast", n: 4 }),
  ),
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
  "age/origin/disabled legacy RTC/transfer gate/bytes/isolation/replay/response/race 10 ratings/escrow/refund/20 spends/zero-sum/immutability OK",
);
import { readFileSync } from "node:fs";
let audits = readFileSync("tests/audit.sql", "utf8")
  .trim()
  .split("\n")
  .map((s) => q(s).all());
assert.deepEqual(
  audits.slice(0, 5).map((x) => x.length),
  [0, 0, 0, 0, 43],
);
assert.deepEqual(
  audits[4].map((t) => t.name),
  [
    "balance",
    "credit_waiter",
    "daily_active",
    "daily_answer",
    "daily_engagement",
    "daily_join",
    "daily_question",
    "emp_forget",
    "first_changed",
    "first_created",
    "first_offered",
    "first_skipped",
    "immutable_audit",
    "immutable_d",
    "immutable_rating",
    "immutable_u",
    "no_delete_audit",
    "opinion_claim",
    "opinion_done",
    "opinion_notify",
    "opinion_retry",
    "opinion_stop",
    "queue_ceiling",
    "routing_clear",
    "routing_redact",
    "routing_refresh_0",
    "routing_refresh_1",
    "routing_refresh_2",
    "routing_refresh_3",
    "routing_refresh_4",
    "routing_refresh_5",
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
let second = await call(b, "prompt", { ...p, bounty: 5 });
assert.ok(second.ok);
assert.ok((await sync(a)).prompts.some((x) => x.id === second.id));
assert.ok((await call(a, "reply", { ...reply, p: second.id })).ok);
let reverse = (await sync(b)).replies.find((x) => x.p === second.id).id;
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
assert.equal((await sync(b)).reserved, 0);
let branch = await call(a, "prompt", {
  ...p,
  context: [reply.body],
  parent: first.id,
});
assert.equal(
  (await sync(a)).prompts.find((x) => x.id === branch.id).parent,
  first.id,
);
assert.equal((await call(c, "prompt", { ...p, parent: first.id })).status, 409);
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
q("update users set seen=0 where id=?").run(d.u);
await sync(d);
assert.equal(
  q("select count(*) n from assignments where p=?").get(isolated).n,
  0,
);
let acquired = 0;
const prepare = DB.prepare.bind(DB);
DB.prepare = (statement) => {
  const st = prepare(statement);
  if (statement.includes("values('gc'")) {
    let all = st.all;
    st.all = () => {
      let r = all();
      if (r.results.length) acquired++;
      return r;
    };
  }
  return st;
};
q("update config set v=0 where k='gc'").run();
q("update users set seen=0").run();
await Promise.all(Array.from({ length: 10 }, () => sync(d)));
assert.equal(acquired, 1);
let last = (await sync(d)).events.at(-1).id;
await Promise.all(Array.from({ length: 6 }, () => call(d, "prompt", p)));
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
// Eight real API ratings between test participants on distinct synthetic tasks.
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
    q("insert into responses values(?,?,?,?,?,null,0)").run(
      rid,
      pid,
      dest.u,
      "Synthetic substantial text for a reply",
      now,
    );
    assert.ok((await call(source, "rate", { r: rid, q: 5 })).ok);
    assert.equal(
      q("select rating from responses where id=?").get(rid).rating,
      5,
    );
    assert.equal(
        q("select count(*) n from movements where r=?").get(rid).n,
        0,
      );
  }
console.log(
  "Reciprocal ratings issue no EMP while ratings persist OK",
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
