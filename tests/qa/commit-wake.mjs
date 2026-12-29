// Exercise the real transaction paths. No follow-up read or timer should be
// needed to signal a live subscriber after its own invitation commits.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { api } from "../../nexus/api.mjs";
import { localHints } from "../../nexus/socket.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

function setup(t, n = 8) {
  const DB = migrateSQLite(database(null, checkpoint));
  const q = (sql) => DB.raw.prepare(sql);
  t.after(() => DB.raw.close());
  const [owner, ...readers] = Array.from({ length: n + 1 }, (_, i) => {
    const id = randomUUID();
    q(`insert into users(id,created,age,mode,lang,seen,cap)
       values(?,unixepoch()-200000,1,?,'ja',unixepoch(),1)`).run(
      id,
      i ? "answer" : "ask",
    );
    return id;
  });
  const assigned = (p) =>
    q("select u from assignments where p=? and skip=0")
      .all(p)
      .map((r) => r.u);
  const origin = "https://example.org";
  function command(user, path, body, env) {
    const token = randomUUID(),
      key = randomUUID();
    q("insert into sessions values(?,?,unixepoch()+600)").run(
      createHash("sha256").update(token).digest("hex"),
      user,
    );
    return async (status = 200) => {
      const res = await api(
        new Request(origin + "/api/" + path, {
          method: "POST",
          body: JSON.stringify(body),
          headers: {
            Origin: origin,
            cookie: "__Host-ne3xs=" + token,
            "X-NE3XS-Client": "1",
            "Content-Type": "application/json",
            "Idempotency-Key": key,
          },
        }),
        { DB, ...env },
      );
      const data = await res.json();
      assert.equal(res.status, status, JSON.stringify(data));
      return data;
    };
  }
  const post = (env) =>
    command(
      owner,
      "prompt",
      {
        body: "question",
        lang: "ja",
        tag: "",
        kind: "adaptive",
        n: 3,
        priority: 0,
        fee: 0,
        bounty: 0,
        days: 1,
        context: [],
      },
      env,
    );
  return { DB, q, owner, readers, assigned, post, command };
}

test("all three live local recipients wake on commit even with 2048 subscribers", async (t) => {
  const { DB, readers, assigned, post } = setup(t, 2048);
  const feed = localHints(DB),
    seen = [],
    jobs = [];
  const release = readers.map((id) => feed.subscribe(id, () => seen.push(id)));
  t.after(() => release.forEach((stop) => stop()));
  const submit = post({ feed, defer: (job) => jobs.push(job) });
  const receipt = await submit(),
    expected = assigned(receipt.id).sort();
  assert.equal(expected.length, 3);
  assert.deepEqual(seen.sort(), expected);
  await Promise.all(jobs);
  assert.deepEqual(await submit(), receipt);
  assert.deepEqual(seen.sort(), expected);
});

test("a lone language match receives the first invitation during a secondary burst", async (t) => {
  const { scheduleExtra } = await import("../../nexus/quiet.mjs");
  const { DB, q, readers, assigned, post, command } = setup(t, 2048);
  const feed = localHints(DB), jobs = [], seen = [];
  const only = readers.at(-1);
  q("update users set lang='en' where mode='answer' and id<>?").run(only);
  q("update users set lang='ja,fr' where id=?").run(only);
  const stop = readers.map((id) => feed.subscribe(id, () => seen.push(id)));
  t.after(() => stop.forEach((release) => release()));
  const env = { DB, feed, stream: {} };
  const now = Math.floor(Date.now() / 1000);
  const allowed = Array.from({ length: 319 }, () => scheduleExtra(env, now));
  assert.equal(allowed.slice(255).filter(Boolean).length, 1);
  const submit = post({ feed, defer: (job) => jobs.push(job) });
  const receipt = await submit();
  assert.deepEqual(assigned(receipt.id), [only]);
  assert.deepEqual(seen, [only]);
  await Promise.all(jobs);
  assert.deepEqual(await submit(), receipt);
  assert.deepEqual(seen, [only]);
  const answer = command(only, "reply", { p: receipt.id, body: "ok", ask: 0 });
  assert.deepEqual(await answer(), await answer());
  assert.equal(q("select count(*) n from responses where p=?").get(receipt.id).n, 1);
});

test("one failed hint does not strand the other committed assignments", async (t) => {
  const { post, assigned } = setup(t);
  const attempts = [];
  const { id } = await post({
    notices: {
      assigned(user) {
        attempts.push(user);
        if (attempts.length === 1) throw Error("notice unavailable");
        if (attempts.length === 2)
          return Promise.reject(Error("notice unavailable"));
      },
    },
  })();
  const expected = assigned(id).sort();
  assert.equal(expected.length, 3);
  assert.deepEqual(attempts.sort(), expected);
});

test("an unavailable notification adapter cannot turn a committed answer into an error", async (t) => {
  const { post, owner, q, assigned, command } = setup(t);
  const { id: p } = await post()(),
    [reader] = assigned(p);
  const hub = [],
    feed = [],
    notice = [];
  const reply = command(
    reader,
    "reply",
    { p, body: "answer", ask: 0 },
    {
      feed: { notify: (user) => feed.push(user) },
      notices: {
        notify(user) {
          notice.push(user);
          throw Error("notice unavailable");
        },
      },
      hub: { notify: (user, id) => hub.push([user, id]) },
    },
  );
  const receipt = await reply();
  assert.deepEqual(await reply(), receipt);
  assert.deepEqual(feed, [owner]);
  assert.deepEqual(notice, [owner]);
  assert.deepEqual(hub, [[owner, receipt.id]]);
  assert.equal(q("select count(*) n from responses where p=?").get(p).n, 1);
  assert.equal(
    q("select count(*) n from user_events where u=? and p=?").get(owner, p).n,
    2,
  );
});

test("an answer rollback sends no hint and a successful retry signals once", async (t) => {
  const { DB, post, owner, q, assigned, command } = setup(t);
  const { id: p } = await post()(),
    [reader] = assigned(p);
  const seen = [];
  const reply = command(
    reader,
    "reply",
    { p, body: "answer", ask: 0 },
    {
      notices: { notify: (...args) => seen.push(args) },
    },
  );
  DB.raw
    .exec(`create trigger fail_after_reply before insert on user_events begin
    select raise(abort,'test constraint'); end`);
  await reply(409);
  assert.deepEqual(seen, []);
  assert.equal(q("select count(*) n from responses where p=?").get(p).n, 0);
  DB.raw.exec("drop trigger fail_after_reply");
  const receipt = await reply();
  assert.deepEqual(await reply(), receipt);
  assert.deepEqual(seen, [[owner]]);
});

for (const shape of ["changes", "meta.changes"]) {
  test("skip wakes only newly assigned readers with " + shape, async (t) => {
    const { DB, post, assigned, command } = setup(t);
    const { id: p } = await post()(),
      before = assigned(p);
    if (shape === "meta.changes") {
      const batch = DB.batch;
      DB.batch = (tx) =>
        batch(tx).map((row) =>
          row.changes === undefined ? row : { meta: row },
        );
    }
    const seen = [];
    const skip = command(
      before[0],
      "skip",
      { p },
      { feed: { assigned: (user) => seen.push(user) } },
    );
    const receipt = await skip(),
      added = assigned(p).filter((id) => !before.includes(id));
    assert.equal(added.length, 1);
    assert.deepEqual(await skip(), receipt);
    assert.deepEqual(seen, added);
  });
}

test("a burst prioritizes each first reply, then releases only its own extra invitations", async (t) => {
  const { monitor } = await import("../../nexus/headroom.mjs");
  const load = monitor();
  const { DB, owner, readers, post, assigned } = setup(t, 2048);
  const feed = localHints(DB),
    jobs = [],
    seen = new Set();
  const stop = readers.map((id) => feed.subscribe(id, () => seen.add(id)));
  t.after(() => stop.forEach((release) => release()));
  for (let i = 0; i < 39; i++) load.enter();
  const { id } = await post({
    feed,
    headroom: load,
    defer: (job) => jobs.push(job),
  })();
  const recipients = assigned(id);
  assert.equal(recipients.length, 3);
  assert.equal(seen.size, 1);
  assert(jobs.length >= 2); // The auth batch can also own a deferred task.
  feed.sentReply(readers[0], id);
  feed.sentReply(owner, randomUUID());
  await Promise.resolve();
  assert.equal(seen.size, 1);
  feed.sentReply(owner, id);
  await Promise.all(jobs);
  assert.deepEqual(seen, new Set(recipients));
});

test("extra invitations time out independently even if the first client stays offline", async (t) => {
  const feed = localHints({});
  const seen = [],
    jobs = [];
  const stop = ["second", "third"].map((u) =>
    feed.subscribe(u, () => seen.push(u)),
  );
  t.after(() => stop.forEach((release) => release()));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [i, u] of ["second", "third"].entries())
    assert(feed.afterFirst("p", "author", u, i + 1, (job) => jobs.push(job)));
  t.mock.timers.tick(749);
  await Promise.resolve();
  assert.deepEqual(seen, []);
  t.mock.timers.tick(1);
  await jobs[0];
  assert.deepEqual(seen, ["second"]);
  t.mock.timers.tick(400);
  await jobs[1];
  assert.deepEqual(seen, ["second", "third"]);
  feed.sentReply("author", "p");
  await Promise.resolve();
  assert.equal(seen.length, 2);
  assert.equal(
    feed.afterFirst("another", "author", "third", 1, () => {
      throw Error("unavailable");
    }),
    false,
  );
  t.mock.timers.tick(2000);
  await Promise.resolve();
  assert.equal(seen.length, 2);
});
