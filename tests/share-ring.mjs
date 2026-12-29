import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import { checkpoint, migrateSQLite } from "./qa/schema.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
async function ring(extraShareMicro) {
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
      now - 200000,
      "ask",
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
  async function call(who, path, body, key = id()) {
    const r = await api(
      new Request("https://example.org/api/" + path, {
        headers: {
          cookie: "__Host-ne3xs=" + who.token,
          "X-NE3XS-Client": "1",
          "content-type": "application/json",
          Origin: "https://example.org",
          "Idempotency-Key": key,
        },
        method: "POST",
        body: JSON.stringify(body),
      }),
      { DB, extraShareMicro },
    );
    const v = await r.json();
    if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
    return { ...v, status: r.status };
  }

  const prompt = {
    body: "A question",
    lang: "ja",
    context: [],
    tag: "",
    n: 3,
    kind: "adaptive",
    priority: 2,
    goal: "metered",
    fee: 0,
    bounty: 0,
    days: 1,
  };

  function totals() {
    const { mint, burn, paid } =
      q(`select coalesce(sum(amount) filter(where kind in ('mine','shortage','contribution','view_reward')),0) mint,
 coalesce(sum(amount) filter(where dst='sink'),0) burn,
 coalesce(sum(amount) filter(where kind='extra_share'),0) paid from movements`).get();
    const total = q("select sum(available_micro_emp) n from wallets").get().n;
    assert.equal(total, 40 * M + mint - burn);
    assert.equal(
      q("select sum(delta_micro_emp) n from ledger_entries").get().n,
      0,
    );
    assert.equal(
      q(
        "select count(*) n from wallets where available_micro_emp<0 or reserved_micro_emp<0",
      ).get().n,
      0,
    );
    return { mint: mint / M, burn: burn / M, paid: paid / M, total: total / M };
  }
  const first = [],
    extra = [];
  for (let i = 0; i < 4; i++) {
    const owner = persons[i];
    // New purchases have been retired. Exercise the still-supported settlement
    // of historical metered_extra contracts, as in tests/metered.mjs.
    const old = totals();
    const rejected = await call(owner, "prompt", prompt);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.error, "INVALID_INPUT");
    assert.equal(q("select count(*) n from prompts").get().n, i);
    assert.deepEqual(totals(), old);
    const post = { id: id() };
    q(
      "insert into prompts values(?,?,?,'[]','ja','','adaptive',3,2,unixepoch(),unixepoch()+86400,0)",
    ).run(post.id, owner.u, prompt.body);
    q("insert into metered_extra values(?)").run(post.id);
    for (let j = 1; j <= 3; j++) {
      const responder = persons[(i + j) % 4];
      q("insert into assignments values(?,?,?,unixepoch(),0)").run(
        post.id,
        responder.u,
        "A00" + j,
      );
      const body = {
        p: post.id,
        body: "Synthetic substantial text for a reply",
        ask: 0,
      };
      const key = id(),
        r = await call(responder, "reply", body, key);
      assert.equal(r.status, 200, JSON.stringify(r));
      assert.deepEqual(await call(responder, "reply", body, key), r);
      const debit = q(
        "select src,dst,amount from movements where kind='utility' and r=?",
      ).all(r.id);
      const shares = q(
        "select src,dst,amount from movements where kind='extra_share' and r=?",
      ).all(r.id);
      assert.deepEqual(
        debit.map((x) => [x.src, x.dst, x.amount]),
        j === 1 ? [] : [[owner.u, "sink", M - extraShareMicro]],
      );
      assert.deepEqual(
        shares.map((x) => [x.src, x.dst, x.amount]),
        j === 1 || !extraShareMicro
          ? []
          : [[owner.u, responder.u, extraShareMicro]],
      );
      (j === 1 ? first : extra).push([owner, r.id]);
    }
  }
  const before = totals();
  assert.equal(before.paid, (8 * extraShareMicro) / M);
  assert.equal(before.burn, ((M - extraShareMicro) * 8) / M);
  assert.equal(before.mint, 0);
  for (const [owner, r] of [...extra, ...first]) {
    const res = await call(owner, "rate", { r, q: 5 });
    assert.equal(res.status, 404);
    assert.equal(res.error, "NOT_FOUND");
  }
  assert.deepEqual(totals(), before);
  assert.equal(
    q("select count(*) n from responses where rating is not null").get().n,
    0,
  );
  // Under historical terms a transferred share excludes a second award on
  // that reply. A zero share leaves the author's view award available.
  async function viewed(list) {
    for (const [owner, r] of list) {
      const key = id(),
        body = { r };
      const view = await call(owner, "viewed", body, key);
      assert.equal(view.status, 200);
      assert.deepEqual(await call(owner, "viewed", body, key), view);
      assert.equal((await call(owner, "viewed", body)).status, 200);
    }
    return totals();
  }
  const afterExtra = await viewed(extra);
  assert.equal(afterExtra.mint, extraShareMicro ? 0 : 8);
  const afterAll = await viewed(first);
  assert.equal(afterAll.mint, afterExtra.mint + 4);
  assert.equal(afterAll.burn, before.burn);
  assert.equal(afterAll.paid, before.paid);
  assert.equal(
    q(`select count(*) n from movements m join responses r on r.id=m.r
 where m.kind in ('extra_share','view_reward') and (m.dst<>r.u or m.p<>r.p)`).get()
      .n,
    0,
  );
  assert.equal(
    q(`select count(*) n from responses a where
   (select count(*) from movements where r=a.id and kind in ('extra_share','view_reward'))<>1`).get()
      .n,
    0,
  );
  assert.equal(q("select count(*) n from responses").get().n, 12);
  assert.equal(
    q(`select count(*) n from emp_balance e where e.micro<>
  (select sum(delta_micro_emp) from ledger_entries where account=e.account)`).get()
      .n,
    0,
  );
  console.log(
    JSON.stringify({ extraShareMicro, before, afterExtra, afterAll }),
  );
  DB.raw.close();
}
for (const share of [0, 500000, 800000, 900000]) await ring(share);
