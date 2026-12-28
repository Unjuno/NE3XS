// Local D1, same authenticated waiting socket. Optional old checkout for
// comparison: node tests/qa/offer-scan.mjs ../previous
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { fixture } from "../fixture85.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";
import { measureBinding } from "../../nexus/diagnostic.mjs";

const baseline = process.argv[2];
const { api } = await import(
  pathToFileURL(resolve(baseline ?? ".", "nexus/api.mjs"))
);

test("repeated waiting reads skip global offers only while the current pulse is fresh", async (t) => {
  const { db, mf } = await fixture(checkpoint);
  t.after(() => mf.dispose());
  await migrateD1(db);
  const q = (text, ...args) => db.prepare(text).bind(...args);
  const [owner, peer, one, two, three, root, token] = Array.from(
    { length: 7 },
    () => id(),
  );
  await db.batch([
    ...[owner, peer, one, two, three].map((u, i) =>
      q(
        "insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,?,unixepoch())",
        u,
        i < 2 ? "ask" : "answer",
      ),
    ),
    q("insert or replace into config values('gc',unixepoch()+600)"),
    q("insert or replace into secrets values('alias',?)", id()),
    q(
      "insert into sessions values(?,?,unixepoch()+600)",
      createHash("sha256").update(token).digest("hex"),
      owner,
    ),
    q(
      "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)",
      root,
      owner,
    ),
    q(
      `with recursive ids(n) as (select 1 union all select n+1 from ids where n<103)
       insert into prompts select 'old-'||n,?,'post','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0 from ids`,
      peer,
    ),
    q(
      "insert into assignments select id,?,'first',unixepoch(),0 from prompts",
      one,
    ),
    q(
      "insert into responses select 'reply-'||id,id,?,'ok',unixepoch(),null,0 from prompts",
      one,
    ),
  ]);
  const stream = {};
  const sync = async (expected) => {
    const m = measureBinding(db, "ws");
    const req = new Request(
      "https://example.test/api/sync/events?cursor=0&wait=" + root,
      { headers: { "X-NE3XS-Client": "1", cookie: "__Host-ne3xs=" + token } },
    );
    const response = await api(req, {
      DB: m.DB,
      stream,
      socketActor: owner,
      socketFrame: true,
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    if (expected !== undefined) {
      assert.deepEqual(
        body.prompts.map((p) => p.id),
        [root],
      );
      assert.equal(body.replies.length, expected);
      assert(body.replies.every((r) => r.p === root));
    }
    const stats = m.report();
    assert(stats.complete);
    return stats.rowsRead;
  };
  const reads = [];
  // Keep this test inside one five-second pulse even on a slow CI host.
  const clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  await q("update users set seen=unixepoch()-6 where id=?", owner).run();
  reads.push(await sync(1));
  for (const [user, n] of [
    [two, 2],
    [three, 3],
  ]) {
    await db.batch([
      q(
        "insert into assignments values(?,?,?,unixepoch(),0)",
        root,
        user,
        id(),
      ),
      q(
        "insert into responses values(?,?,?,'ok',unixepoch(),null,0)",
        id(),
        root,
        user,
      ),
    ]);
    reads.push(await sync(n));
  }
  console.log(JSON.stringify({ covered: 104, reads }));
  if (!baseline)
    assert(
      Math.max(...reads.slice(1)) < 50,
      "repeated dirty read must not scan covered prompts",
    );

  // Switching a mode in another tab resets seen. An unserved root may
  // now be offered even while this connection's last pulse is recent.
  const other = id();
  await db.batch([
    q("update users set seen=0 where id=?", owner),
    q("update users set mode='ask' where mode='answer'"),
    q(
      "insert into prompts values(?,?,'waiting','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)",
      other,
      peer,
    ),
  ]);
  await sync();
  const answered = await q(
    "select count(*) n from assignments where p=? and u=? and skip=0",
    other,
    owner,
  ).first();
  assert.equal(answered.n, 1);
  const quota = await q(
    "select sum(n) n from limits where k like ?",
    owner + ":r%",
  ).first();
  assert.equal(quota.n, 4);
});
