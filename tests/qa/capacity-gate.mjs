// node --test tests/qa/capacity-gate.mjs
// Competing API calls, serialized by real SQLite transactions in a private DB.
// This is a correctness regression, not a throughput or production D1 test.
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import test from "node:test";
import { api } from "../../nexus/api.mjs";
import { budget, meter } from "../../nexus/economy.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const origin = "https://example.test";
const prompt = {
  body: "今日は晴れ", lang: "ja", kind: "adaptive", n: 3, tag: "", context: [],
  days: 1, bounty: 0, priority: 0, fee: 3,
};

function setup(t) {
  const DB = migrateSQLite(database(null, checkpoint));
  t.after(() => DB.raw.close());
  const sql = text => DB.raw.prepare(text);
  const count = clause => sql("select count(*) n from " + clause).get().n;
  function actor(funds = 6e6) {
    const id = uuid(), token = uuid();
    sql(`insert into users(id,created,age,mode,lang,seen,cap)
         values(?,unixepoch()-200000,1,'ask','ja',unixepoch(),1)`).run(id);
    sql("insert into sessions values(?,?,unixepoch()+600)")
      .run(createHash("sha256").update(token).digest("hex"), id);
    if (funds) sql("insert into movements values(?,'mint',?,?,'fixture',null,null,unixepoch(),null)")
      .run(uuid(), id, funds);
    return { id, token, key: uuid() };
  }
  async function post(who, body = prompt, key = who.key) {
    const path = body.p ? "close" : "prompt";
    const response = await api(new Request(origin + "/api/" + path, {
      method: "POST", body: JSON.stringify(body), headers: {
        Origin: origin, cookie: "__Host-ne3xs=" + who.token, "X-NE3XS-Client": "1",
        "X-NE3XS-UI": "simple", "Content-Type": "application/json", "Idempotency-Key": key,
      },
    }), path === "prompt" ? { DB, meterInBatch: true } : { DB, pressure: await meter(DB) });
    return { status: response.status, data: await response.json() };
  }
  function audit(pending, receipts, fees) {
    assert.equal(count("prompts where closed=0 and expires>unixepoch()"), pending);
    assert.equal(count("waiting_first"), pending); // No readers in this fixture.
    assert.equal(count("idempotency_keys"), receipts);
    assert.equal(count("movements where kind!='fixture'"), fees);
    assert.equal(count(`movements m join prompts p on p.id=m.p
      where m.kind='question' and m.src=p.u and m.dst='sink' and m.amount=3000000`), fees);
    assert.equal(count("wallets where available_micro_emp<0 or reserved_micro_emp<>0"), 0);
    assert.equal(sql("select sum(delta_micro_emp) n from ledger_entries").get().n, 0);
    assert.equal(count(`(select account,sum(delta_micro_emp) total from ledger_entries group by account) l
      full join emp_balance e using(account) where l.total is not e.micro`), 0);
    assert.deepEqual(sql("pragma foreign_key_check").all(), []);
    assert.equal(sql("pragma integrity_check").get().integrity_check, "ok");
  }
  return { sql, actor, post, audit, count };
}

test("499 pending + 12 concurrent submissions admit one, then close releases a slot", async t => {
  const { sql, actor, post, audit, count } = setup(t);
  const owner = actor(0);
  const seed = sql(`insert into prompts values(?,?,'body','[]','ja','','adaptive',
                    10,0,unixepoch(),unixepoch()+600,0)`);
  for (let i = 0; i < 499; i++) seed.run(uuid(), owner.id);
  const contenders = Array.from({ length: 12 }, () => actor());
  audit(499, 0, 0);
  const results = await Promise.all(contenders.map(who => post(who)));
  const winners = results.filter(r => r.status === 200);
  assert.equal(winners.length, 1);
  const [saved] = winners;
  const winner = contenders[results.indexOf(saved)];
  const rejected = { status: 429, data: { error: "QUEUE_SATURATED" } };
  results.forEach((r, i) => {
    if (r !== saved) assert.deepEqual(r, rejected);
    const balance = sql("select micro from emp_balance where account=?").get(contenders[i].id);
    assert.equal(balance.micro, r === saved ? 3e6 : 6e6);
  });
  assert.equal(sql("select sum(hits) n from request_meter").get().n, 12);
  assert.deepEqual(await post(winner), saved);
  assert.deepEqual(await post(winner, { ...prompt, body: "別の投稿" }),
    { status: 409, data: { error: "KEY_CONFLICT" } });
  const free = actor(0), freeBody = { ...prompt, fee: 0 };
  assert.deepEqual(await post(free, freeBody), rejected);
  assert.equal(count("limits where k like '%:free-question'"), 0);
  assert.equal(count("first_question"), 2); // Seed owner and accepted account only.
  audit(500, 1, 1);

  assert.equal((await post(winner, { p: saved.data.id }, uuid())).status, 200);
  audit(499, 2, 1);
  const retry = contenders.find(who => who !== winner);
  const second = await post(retry); // Same key that lost the first race.
  assert.equal(second.status, 200);
  assert.deepEqual(await post(retry), second);
  audit(500, 3, 2);
  assert.equal((await post(retry, { p: second.data.id }, uuid())).status, 200);
  const third = await post(free, freeBody);
  assert.equal(third.status, 200);
  assert.deepEqual(await post(free, freeBody), third);
  assert.equal(count("limits where k like '%:free-question'"), 1);
  audit(500, 5, 2);
});

test("budget levels preserve request, pace and storage boundaries", () => {
  const end = new Date("2027-01-31T12:00:00Z");
  // Lock the current JS floating-point behavior at each nominal threshold.
  for (const [hits, level] of [[275000, 0], [360000, 1], [425000, 2]]) {
    assert.equal(budget(hits - 1, 0, end), level);
    assert.equal(budget(hits, 0, end), level);
    assert.equal(budget(hits + 1, 0, end), level + 1);
  }
  const start = new Date("2027-01-01T12:00:00Z");
  assert.equal(budget(30000, 0, start), 1);
  assert.equal(budget(50000, 0, start), 2);
  assert.equal(budget(0, 2 ** 29 - 1, end), 0);
  assert.equal(budget(0, 2 ** 29, end), 3);
});

test("budget pause charges no EMP, preserves receipts and allows retry after reset", async t => {
  const { sql, actor, post, audit } = setup(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const month = new Date().toISOString().slice(0, 7);
  sql("insert into request_meter values(?,424999)").run(month);
  const who = actor(), key = uuid();
  const accepted = await post(who);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await post(who, prompt, key), { status: 429, data: { error: "BUDGET_PAUSE" } });
  assert.deepEqual(await post(who), accepted);
  assert.equal(sql("select hits from request_meter where month=?").get(month).hits, 425002);
  audit(1, 1, 1);
  // Move only the fixture's counter to an older month. SQLite's clock stays live.
  sql("update request_meter set month='2000-01' where month=?").run(month);
  const retry = await post(who, prompt, key);
  assert.equal(retry.status, 200);
  assert.notEqual(retry.data.id, accepted.data.id);
  assert.equal(sql("select hits from request_meter where month=?").get(month).hits, 1);
  audit(2, 2, 2);
});
