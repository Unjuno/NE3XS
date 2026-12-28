// Run with node tests/qa/shortlist.mjs. This replays the exact bound
// statement from an adaptive prompt on an isolated Miniflare D1 fixture.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { api } from "../../nexus/api.mjs";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

const id = (n) =>
  n.toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000";

test("fresh roots seek and wrap, recheck eligibility, and expand sparse windows", async (t) => {
  const { db, mf } = await fixture(checkpoint);
  t.after(() => mf.dispose());
  await migrateD1(db);
  const query = (text, ...args) => db.prepare(text).bind(...args);
  const owner = id(0),
    token = randomUUID();
  await db.batch([
    query(
      "insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,'ask',unixepoch())",
      owner,
    ),
    query(
      "insert into sessions values(?,?,unixepoch()+600)",
      createHash("sha256").update(token).digest("hex"),
      owner,
    ),
  ]);

  let shortlist;
  const DB = {
    prepare(text) {
      if (!text.includes("from shortlist as users")) return db.prepare(text);
      return {
        bind(...args) {
          shortlist ??= (pivot) =>
            query(text, pivot, pivot, ...args.slice(2)).all();
          return query(text, ...args);
        },
      };
    },
    batch: db.batch.bind(db),
  };
  const origin = "https://example.org";
  const response = await api(
    new Request(origin + "/api/prompt", {
      method: "POST",
      headers: {
        Origin: origin,
        cookie: "__Host-ne3xs=" + token,
        "X-NE3XS-Client": "1",
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        body: "おすすめの本は？",
        lang: "ja",
        tag: "",
        kind: "adaptive",
        n: 3,
        priority: 0,
        fee: 0,
        bounty: 0,
        days: 1,
        context: [],
      }),
    }),
    { DB },
  );
  const prompt = await response.json();
  assert.equal(response.status, 200, JSON.stringify(prompt));
  assert.ok(shortlist);

  await db.batch([
    query(`with recursive ids(n) as (select 1 union all select n+1 from ids where n<1000)
      insert into users(id,created,age,mode,lang,seen,cap)
      select printf('%08x-0000-4000-8000-000000000000',n),unixepoch()-200000,1,'answer','ja',unixepoch(),1 from ids`),
    query("update users set mode='answer' where id=?", owner),
    query("update users set seen=unixepoch()-120 where id=?", id(1)),
    query("update users set active=0 where id=?", id(2)),
    query("update users set mode='ask' where id=?", id(3)),
    query("update users set lang='en' where id=?", id(4)),
    query("insert into blocks values(?,?),(?,?)", owner, id(5), id(6), owner),
    query(
      "insert into assignments values(?,?,?,unixepoch(),0)",
      prompt.id,
      id(7),
      "busy",
    ),
  ]);

  const dense = await shortlist(id(995));
  assert.ok(
    dense.meta.rows_read < 200,
    "a healthy shortlist should not scan 1,000 users",
  );
  const picked = new Set(dense.results.map((row) => row.id));
  assert.equal(picked.size, 16);
  assert.ok(
    picked.has(id(995)) && picked.has(id(1000)),
    "include end of ID range",
  );
  assert.ok(picked.has(id(8)), "wrap past ineligible peers and owner");
  for (let i = 0; i <= 7; i++) assert.ok(!picked.has(id(i)));

  await db.batch([
    query("update users set lang='en' where id>?", id(7)),
    query("update users set lang='en,ja' where id=?", id(700)),
  ]);
  const sparse = await shortlist(id(1));
  assert.deepEqual(
    sparse.results.map((row) => row.id),
    [id(700)],
  );
  await query("update users set seen=unixepoch()-120 where id=?", id(700)).run();
  assert.equal((await shortlist(id(1))).results.length, 0);
});
