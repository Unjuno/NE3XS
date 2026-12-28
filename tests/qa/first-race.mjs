// node tests/qa/first-race.mjs [../previous]
// The load driver answers only the top prompt per notified responder.
// Interleave one competing first delivery exactly after the sweep's shortlist.
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
import test from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const { api } = await import(
  pathToFileURL(resolve(process.argv[2] ?? ".", "nexus/api.mjs"))
);

function setup(t) {
  const DB = migrateSQLite(database(null, checkpoint));
  const { raw, prepare } = DB;
  t.after(() => raw.close());
  const now = Math.floor(Date.now() / 1000);
  raw.function("unixepoch", () => now);
  t.mock.method(Date, "now", () => now * 1000);
  // Equal responder scores preserve the SQL sample order.
  t.mock.method(Math, "random", () => 0.5);
  const q = (text) => raw.prepare(text);
  q("insert or replace into config values('gc',unixepoch()+600)").run();
  q("insert or replace into secrets values('alias',?)").run(id());
  const account = (mode) => {
    const user = id();
    q(
      "insert into users(id,created,age,mode,lang,seen,tags,cap) values(?,unixepoch()-200000,1,?,'ja',unixepoch()-12,'books',5)",
    ).run(user, mode);
    return user;
  };
  const primary = account("answer");
  // Keep the ordinary one-second wave lease active during the recipient reads.
  for (let i = 1; i < 64; i++) account("answer");
  for (let i = 0; i < 2; i++)
    q(
      "insert into prompts values(?,?,'post','[]','ja','books','adaptive',10,0,unixepoch(),unixepoch()+600,0)",
    ).run(id(), account("ask"));
  const notified = new Set();
  const notices = { assigned: (u) => notified.add(u), notify() {} };
  const sessions = new Map();
  async function call(user, reply) {
    if (!sessions.has(user)) {
      const token = id();
      q("insert into sessions values(?,?,unixepoch()+600)").run(
        createHash("sha256").update(token).digest("hex"),
        user,
      );
      sessions.set(user, token);
    }
    const origin = "https://example.org";
    const res = await api(
      new Request(
        origin + "/api/" + (reply ? "reply" : "sync/events?cursor=0"),
        {
          method: reply ? "POST" : "GET",
          headers: {
            Origin: origin,
            cookie: "__Host-ne3xs=" + sessions.get(user),
            "X-NE3XS-Client": "1",
            "X-NE3XS-UI": "simple",
            "Content-Type": "application/json",
            "Idempotency-Key": id(),
          },
          body: reply
            ? JSON.stringify({ p: reply, body: "OK", ask: 0 })
            : undefined,
        },
      ),
      {
        DB,
        notices,
        socketActor: user,
        socketFrame: true,
        stream: reply ? undefined : {},
      },
    );
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body;
  }
  let pool,
    injected = false;
  const hooks = {};
  DB.prepare = (text) => {
    const stmt = prepare(text);
    if (
      !text.includes("with available_users as not materialized") &&
      !text.includes("from shortlist as users")
    )
      return stmt;
    const all = stmt.all;
    stmt.all = () => {
      const r = all();
      if (!injected) {
        if (text.includes("with available_users as not materialized"))
          pool = r.results;
        else {
          assert.equal(pool.length, 2);
          assert(
            r.results.length >= 4 && r.results.every((row) => row.busy === 0),
          );
          injected = true;
          const [first, second] = pool;
          const winner = r.results[0].id;
          q("insert into assignments values(?,?,'first',unixepoch(),0)").run(
            second.id,
            winner,
          );
          notified.add(winner);
          hooks.interleave?.(first, r.results);
        }
      }
      return r;
    };
    return stmt;
  };
  async function run() {
    await call(primary);
    assert(injected);
    const readers = Array.from(notified);
    const inboxes = await Promise.all(readers.map((u) => call(u)));
    for (const [i, { prompts }] of inboxes.entries()) {
      assert(prompts.length > 0);
      await call(readers[i], prompts[0].id);
    }
    const facts = q(`select
      (select count(*) from assignments where skip=0) assigned,
      (select count(distinct u) from assignments where skip=0) recipients,
      (select count(distinct p) from responses) answered,
      (select count(*) from waiting_first) pending`).get();
    assert.equal(q("select count(*) n from movements").get().n, 0);
    return { ...facts };
  }
  return { q, hooks, run };
}

test("a racing first assignment leaves both roots reachable by distinct one-shot readers", async (t) => {
  const { run } = setup(t);
  assert.deepEqual(await run(), {
    assigned: 2,
    recipients: 2,
    answered: 2,
    pending: 0,
  });
});

test("the first slot still checks new blocks and language changes at commit", async (t) => {
  const { q, hooks, run } = setup(t);
  const excluded = [];
  hooks.interleave = (first, rows) => {
    const blocked = rows[1].id,
      moved = rows[2].id;
    excluded.push(blocked, moved);
    q("insert into blocks values(?,?)").run(blocked, first.u);
    q("update users set lang='en' where id=?").run(moved);
  };
  const facts = await run();
  for (const u of excluded)
    assert.equal(q("select count(*) n from assignments where u=?").get(u).n, 0);
  assert.deepEqual(facts, {
    assigned: 2,
    recipients: 2,
    answered: 2,
    pending: 0,
  });
});

test("the only eligible respondent can still receive both posts within cap", async (t) => {
  const { q, hooks, run } = setup(t);
  hooks.interleave = (first, rows) => {
    q("update users set lang='en' where mode='answer' and id<>?").run(
      rows[0].id,
    );
  };
  const { assigned, recipients, pending } = await run();
  assert.deepEqual(
    { assigned, recipients, pending },
    { assigned: 2, recipients: 1, pending: 0 },
  );
});
