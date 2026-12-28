// node tests/qa/ask-race.mjs [../previous]
// Run the real waiting reads in the gap between the prompt transaction
// (including its shortlist) and the first direct assignment statement.
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const { api } = await import(
  pathToFileURL(resolve(process.argv[2] ?? ".", "nexus/api.mjs"))
);

async function race(t, invitations, scenario = "open") {
  const DB = migrateSQLite(database(null, checkpoint));
  const { raw, batch } = DB;
  t.after(() => raw.close());
  const now = Math.floor(Date.now() / 1000);
  t.mock.method(Date, "now", () => now * 1000);
  t.mock.method(Math, "random", () => 0.5);
  raw.function("unixepoch", () => now);
  const q = (s) => raw.prepare(s);
  q("insert or replace into config values('gc',unixepoch()+900)").run();
  q("insert or replace into secrets values('alias',?)").run(id());
  const account = (mode) => {
    const u = id(),
      token = id();
    q(
      "insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,?,unixepoch())",
    ).run(u, mode);
    q("insert into sessions values(?,?,unixepoch()+900)").run(
      createHash("sha256").update(token).digest("hex"),
      u,
    );
    return { u, token };
  };
  const owner = account("ask"),
    notified = new Set();
  const readers = Array.from(
    { length: scenario === "stale" ? 4 : 16 },
    () => account("answer").u,
  );
  const waiting = Array.from({ length: invitations }, () => {
    const actor = account("ask"),
      root = id();
    // The other waiting posts have a different language so there is only
    // one eligible invitation per read regardless of SQLite random order.
    q(
      "insert into prompts values(?,?,'other','[]','en','','adaptive',10,0,unixepoch(),unixepoch()+900,0)",
    ).run(root, actor.u);
    return { ...actor, root };
  });
  async function request(actor, path, payload) {
    const origin = "https://example.org";
    const res = await api(
      new Request(origin + "/api/" + path, {
        method: payload ? "POST" : "GET",
        headers: {
          Origin: origin,
          cookie: "__Host-ne3xs=" + actor.token,
          "X-NE3XS-Client": "1",
          "Content-Type": "application/json",
          "Idempotency-Key": id(),
        },
        body: payload ? JSON.stringify(payload) : undefined,
      }),
      {
        DB,
        notices: { assigned: (u) => notified.add(u), notify() {} },
        socketActor: actor.u,
        socketFrame: true,
        stream: payload ? undefined : {},
      },
    );
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body;
  }
  // Holding only the completed batch result keeps the DB available for the
  // competing readers. This interleaving uses no sleep or wall-clock race.
  const committed = Promise.withResolvers(),
    release = Promise.withResolvers();
  DB.batch = async (statements) => {
    const rows = batch(statements);
    const root = q("select id from prompts where u=?").get(owner.u);
    if (root) {
      DB.batch = batch;
      committed.resolve({ p: root.id, candidates: rows.at(-1).results });
      await release.promise;
    }
    return rows;
  };
  const prompt = request(owner, "prompt", {
    body: "hello",
    lang: "ja",
    context: [],
    tag: "",
    kind: "adaptive",
    n: 3,
    priority: 0,
    bounty: 0,
    days: 1,
    fee: 0,
  });
  const { p, candidates } = await Promise.race([
    committed.promise,
    prompt.then(() => assert.fail("missing direct preselection")),
  ]);
  const active = () =>
    q("select u from assignments where p=? and skip=0")
      .all(p)
      .map((row) => row.u);
  try {
    assert.deepEqual(new Set(candidates.map((c) => c.id)), new Set(readers));
    assert.deepEqual(active(), []);
    for (const actor of waiting) {
      await request(actor, "sync/events?cursor=0&wait=" + actor.root);
    }
    assert.deepEqual(new Set(active()), new Set(waiting.map((a) => a.u)));
    assert.equal(
      q("select count(*) n from waiting_first where pending=?").get(p).n,
      0,
    );
    if (scenario === "typing") {
      q("insert into composing values(?,?,unixepoch(),unixepoch()+7)").run(
        p,
        waiting[0].u,
      );
    }
    if (scenario === "answered") {
      await request(waiting[0], "reply", {
        p,
        body: "already answered",
        ask: 0,
      });
      assert.equal(q("select count(*) n from responses where p=?").get(p).n, 1);
    }
    if (scenario === "stale") {
      const [skipped, blocked, reverse] = candidates;
      q("insert into assignments values(?,?,?,unixepoch(),1)").run(
        p,
        skipped.id,
        id(),
      );
      q("insert into blocks values(?,?)").run(owner.u, blocked.id);
      q("insert into blocks values(?,?)").run(reverse.id, owner.u);
    }
  } finally {
    release.resolve();
    assert.equal((await prompt).id, p);
  }
  const recipients = active();
  assert(
    recipients.length <= 3,
    "fresh wave must not exceed three active invitations",
  );
  for (const actor of waiting)
    assert(recipients.includes(actor.u), "preserve the waiting invitation");
  const direct = recipients.filter((u) => readers.includes(u));
  assert.deepEqual(notified, new Set(direct));
  assert.equal(q("select count(*) n from movements").get().n, 0);
  return { direct, candidates };
}

for (const count of [1, 2]) {
  test(
    "direct delivery still reaches a responder after " +
      count +
      " waiting offer" +
      (count === 1 ? "" : "s"),
    async (t) => {
      const { direct } = await race(t, count);
      assert(direct.length >= 1, "no answer-mode recipient");
    },
  );
}

test("a full first wave of three waiting readers cannot add a fourth invitation", async (t) => {
  const { direct } = await race(t, 3);
  assert.deepEqual(direct, []);
});

test("a reply committed during the race stops further direct offers", async (t) => {
  const { direct } = await race(t, 1, "answered");
  assert.deepEqual(direct, []);
});

test("a waiting invitation cannot revive a skip or bypass a block in either direction", async (t) => {
  const { direct, candidates } = await race(t, 2, "stale");
  assert.deepEqual(direct, [candidates[3].id]);
});

test("an active composing lease preserves the waiting reader's grace period", async (t) => {
  const { direct } = await race(t, 1, "typing");
  assert.deepEqual(direct, []);
});
