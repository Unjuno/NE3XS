import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import { checkpoint, migrateSQLite } from "./qa/schema.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
import { mock } from "node:test";
import { shortageAward } from "../nexus/issuance.mjs";

// Keep the historical SQL as a positive control on a separate fixture.
// It must never be called by the current reply handler.
async function ring(legacy) {
  const DB = migrateSQLite(database(null, checkpoint)),
    q = (s) => DB.raw.prepare(s),
    M = 1e6,
    now = Math.floor(Date.now() / 1000);
  // The historical SQL uses UTC-day counters. Keep the burn and the
  // replies on the same day even if this test starts near midnight.
  DB.raw.function("unixepoch", () => now);
  const persons = [];
  for (let i = 0; i < 11; i++) {
    const u = id(),
      token = id();
    persons.push({ u, token });
    q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
      u,
      now - 900000,
      "ask",
      0,
    );
    q("insert into sessions values(?,?,?)").run(
      createHash("sha256").update(token).digest("hex"),
      u,
      now + 600,
    );
    q(
      "insert into movements values(?,'mint',?,10000000,'grant',null,null,?-900000,null)",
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
      { DB },
    );
    const v = await r.json();
    if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
    return { ...v, status: r.status };
  }
  const outsider = persons[10];
  const group = () =>
    q("select sum(available_micro_emp) n from wallets where user_id<>?").get(
      outsider.u,
    ).n / M;
  const start = group();
  const roots = [];
  for (let i = 0; i < 8; i++) {
    const p = id();
    q(
      "insert into prompts values(?,?,?,'[]','ja','','adaptive',10,0,?,?,0)",
    ).run(p, persons[i].u, "Fixture", now - 90, now + 600);
    q("insert into assignments values(?,?,?,unixepoch(),0)").run(
      p,
      persons[8].u,
      "B001",
    );
    roots.push(p);
  }
  const send = (p, k = id()) =>
    call(
      persons[8],
      "reply",
      { p, body: "Synthetic substantial answer", ask: 0 },
      k,
    );
  const replies = [];
  const record = (res) => {
    assert.equal(res.status, 200, JSON.stringify(res));
    replies.push(res.id);
    assert.equal(
      q("select count(*) n from movements where r=?").get(res.id).n,
      0,
    );
    if (legacy) q(shortageAward).run(res.id, id());
  };
  record(await send(roots[0]));
  assert.equal(group(), start);
  q(
    "insert into movements values(?,?,'sink',4000000,'utility',null,null,unixepoch(),null)",
  ).run(id(), outsider.u);
  for (const p of roots.slice(1)) {
    const key = id(),
      res = await send(p, key);
    record(res);
    assert.deepEqual(await send(p, key), res);
  }
  assert.equal(start, 100);
  const replyOnly = group();
  assert.equal(replyOnly, start + (legacy ? 3 : 0));
  assert.equal(
    q("select count(*) n from movements where kind='shortage'").get().n,
    legacy ? 3 : 0,
  );
  assert.equal(q("select count(*) n from responses").get().n, 8);
  assert.equal(
    q("select available_micro_emp from wallets where user_id=?").get(outsider.u)
      .available_micro_emp,
    6 * M,
  );
  for (const [i, r] of replies.entries()) {
    const key = id(),
      body = { r };
    const view = await call(persons[i], "viewed", body, key);
    assert.equal(view.status, 200);
    assert.deepEqual(await call(persons[i], "viewed", body, key), view);
    assert.equal((await call(persons[i], "viewed", body)).status, 200);
    const entries = q("select * from movements where r=?").all(r);
    assert.equal(entries.length, 1);
    const [credit] = entries;
    assert.equal(
      credit.kind,
      legacy && i >= 1 && i <= 3 ? "shortage" : "view_reward",
    );
    assert.equal(credit.p, roots[i]);
    assert.equal(credit.src, "mint");
    assert.equal(credit.dst, persons[8].u);
    assert.equal(credit.issuer, persons[i].u);
    assert.equal(credit.amount, M);
  }
  assert.equal(group(), start + 8);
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
  assert.equal(
    q(`select count(*) n from emp_balance e where e.micro<>
  (select sum(delta_micro_emp) from ledger_entries where account=e.account)`).get()
      .n,
    0,
  );
  console.log({
    legacySqlControl: legacy,
    start,
    externalBurn: 4,
    replyOnly,
    afterViews: group(),
  });
  DB.raw.close();
}
mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 29, 12) });
try {
  await ring(false);
  await ring(true);
} finally {
  mock.timers.reset();
}
