import { pricing, budget } from "../nexus/economy.mjs";
import { reward } from "../nexus/api.mjs";
import assert from "node:assert/strict";
for (const [hits, level] of [
  [0, 0],
  [280000, 1],
  [370000, 2],
  [430000, 3],
])
  assert.equal(budget(hits, 0, new Date("2027-01-31")), level);
assert.equal(budget(0, 2 ** 29), 3);
for (const [volume, waiting, slots, rate] of [
  [40, 0, 100, 0.25],
  [200, 5, 50, 0.3],
  [1000, 80, 10, 0.3],
  [2000, 450, 5, 0.1],
  [500, 20, 20, 0.9],
]) {
  let minted = 0,
    burned = 0,
    allM = 0,
    allB = 0,
    fees = new Set(),
    flips = 0,
    prev;
  const daily = [];
  for (let h = 0; h < 365 * 24; h++) {
    const { fee, factor } = pricing({
      waiting,
      slots,
      volume,
      minted,
      burned,
      awards: volume * rate,
    });
    assert(fee >= 0 && fee <= 10 && factor > 0 && factor <= 3);
    const earned = reward(120, 5, factor) / 1e6;
    assert(earned <= 50);
    const m = (volume / 24) * rate * earned,
      b = (volume / 24) * fee * 0.8;
    if (h >= 24) {
      const [a, c] = daily[h % 24];
      minted -= a;
      burned -= c;
    }
    daily[h % 24] = [m, b];
    minted += m;
    burned += b;
    allM += m;
    allB += b;
    if (prev !== undefined && prev !== fee) flips++;
    prev = fee;
    fees.add(fee);
  }
  assert(flips <= 2);
  assert(Math.abs(allM - allB) / allB < 0.2);
  console.log({
    volume,
    waiting,
    rate,
    fees: [...fees],
    flips,
    issued: Math.round(allM),
    burned: Math.round(allB),
    net: Math.round(allM - allB),
  });
}
import { database } from "./db.mjs";
import { checkpoint, migrateSQLite } from "./qa/schema.mjs";
import { createHash, randomUUID as id } from "node:crypto";
import { api } from "../nexus/api.mjs";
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
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
  ).run(id(), u, now);
}
const [a, b, c, d] = persons;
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
    { DB },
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

assert.equal((await call(a, "prompt", p)).error, "PRICE_CHANGED");
const k = id(),
  paid = { ...p, fee: 3 };
const first = await call(a, "prompt", paid, k);
assert.equal(first.status, 200);
assert.deepEqual(await call(a, "prompt", paid, k), first);
assert.equal((await sync(a)).balance, 7 * M);
await sync(b);
assert.equal(
  (
    await call(b, "reply", {
      p: first.id,
      body: "An answer in the correct conversation",
      ask: 0,
    })
  ).status,
  200,
);
const r = (await sync(a)).replies[0].id;
assert.equal((await call(a,"rtc/invite",{r})).status,403);
assert.equal((await sync(a)).balance,7*M);
// The legacy 2 EMP follow-up can only be replayed from its old receipt.
// New posts are independent. A rejected branch must not incur a charge.
const legacy = {
  fee: 2, body: p.body, context: [], parent: first.id, follow: r, lang: p.lang,
  tag: p.tag, kind: p.kind, n: p.n, priority: 0, days: 1, bounty: 0,
};
assert.deepEqual(await call(a, "prompt", legacy), {status: 400, error: "INVALID_INPUT"});
const oldKey = id(), oldReceipt = {ok: true, id: id()};
q("insert into idempotency_keys values(?,?,?,?,?)").run(
  a.u, oldKey, createHash("sha256").update("prompt" + JSON.stringify(legacy)).digest("hex"),
  JSON.stringify(oldReceipt), now,
);
assert.deepEqual(await call(a, "prompt", legacy, oldKey), {...oldReceipt, status: 200});
assert.equal((await sync(a)).balance, 7 * M);
assert.equal(q("select count(*) n from prompts").get().n, 1);
const second = await call(a, "prompt", paid);
assert.equal(second.status, 200);
assert.notEqual(second.id, first.id);
assert.equal((await sync(a)).balance, 4 * M);
assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n, 0);
console.log(
  "PASS fee confirmation, idempotency, legacy receipt, retired branches and RTC, conservation",
);
// Budget guard as observed through the public worker, simulated UTC reset.
import worker from "../dist/server/index.js";
const month = new Date().toISOString().slice(0, 7);
q("insert or replace into request_meter values(?,430000)").run(month);
async function metered(payload) {
  const headers = {
    cookie: "__Host-ne3xs=" + a.token,
    Origin: "https://example.org",
    "Content-Type": "application/json",
    "X-NE3XS-Client": "1",
    "Idempotency-Key": id(),
  };
  const response = await worker.fetch(
    new Request(
      "https://example.org/api/" + (payload ? "prompt" : "sync/events"),
      {
        headers,
        method: payload ? "POST" : "GET",
        body: JSON.stringify(payload),
      },
    ),
    { DB },
  );
  return response.json();
}
assert.equal((await metered()).pressure, 3);
assert.equal((await metered(paid)).error, "BUDGET_PAUSE");
assert.equal((await sync(a)).balance, 4 * M);
q("update request_meter set month='2020-01' where month=?").run(month);
assert.equal((await metered()).pressure, 0);
console.log("PASS UTC budget guard, no debit, automatic re-open");
const fresh = { u: id(), token: id() };
q("insert into users(id,created,age) values(?,unixepoch(),1)").run(fresh.u);
q("insert into sessions values(?,?,unixepoch()+600)").run(
  createHash("sha256").update(fresh.token).digest("hex"),
  fresh.u,
);

const starter = await sync(fresh);
assert.equal(starter.fee, 0);
assert.equal(starter.dailyFree, true);
assert.equal(starter.freeAt, 0);
assert.equal((await sync(a)).fee, 3);
const free = await call(fresh, "prompt", p);
assert.equal(free.status, 200);
const repeated = await call(fresh, "prompt", p);
assert.equal(repeated.error, "PRICE_CHANGED");
assert.equal(repeated.status, 409);
const locked=await sync(fresh);
assert.equal(locked.fee, 3);
assert.equal(locked.dailyFree, false);
assert.equal(locked.freeAt, q("select expires from limits where k=?").get(fresh.u + ":free-question").expires);
assert.equal(repeated.freeAt,locked.freeAt);
assert.ok(locked.freeAt>=free.created+86400);
// Advance only this synthetic account beyond the rolling 24-hour slot.
q("update prompts set created=created-86401, expires=expires-86401 where id=?").run(free.id);
q("update limits set expires=unixepoch()-1 where k=?").run(fresh.u + ":free-question");
const reopened=await sync(fresh);
assert.equal(reopened.dailyFree, true);
assert.equal(reopened.freeAt, 0);
assert.equal(reopened.fee, 0);
const contenders = await Promise.all(
  Array.from({ length: 4 }, () => call(fresh, "prompt", p)),
);
assert.equal(contenders.filter((c) => c.status === 200).length, 1);
assert.ok(contenders.filter(c=>c.status!==200).every(c=>c.status===409 && c.error==="PRICE_CHANGED"));
assert.equal((await sync(fresh)).fee, 3);
assert.equal(q("select count(*) n from movements where src=? or dst=?").get(fresh.u,fresh.u).n, 0);
assert.equal((await sync(fresh)).balance, 0);
assert.equal((await call(fresh, "prompt", p)).error, "PRICE_CHANGED");
console.log(
  "PASS uncredited newcomer: first use, one waiver per rolling day under concurrent submissions, no mint",
);
