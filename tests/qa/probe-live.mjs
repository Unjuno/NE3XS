// npm run build && node --test tests/qa/probe-live.mjs
// Two independent TCP upgrades to the compiled local Worker. Direct DB
// changes stand in for commits on another isolate with no local wakeup.
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { once, on } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import { workerFixture } from "./worker-fixture.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

test("quiet frames cross request contexts and never authorize assignment or revoked reads", async (t) => {
  const { mf, db } = await workerFixture(checkpoint);
  t.after(() => mf.dispose());
  await migrateD1(db);
  const base = await mf.ready;
  const actor = () => ({ id: uuid(), token: uuid() });
  const a = actor(),
    b = actor(),
    owner = actor();
  const sql = (text, ...args) => db.prepare(text).bind(...args);
  await db.batch([
    sql("insert or replace into config values('gc',unixepoch()+900)"),
    ...[a, b, owner].flatMap(({ id, token }) => [
      sql(
        "insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,?,unixepoch())",
        id,
        id === owner.id ? "ask" : "answer",
      ),
      sql(
        "insert into sessions values(?,?,unixepoch()+600)",
        createHash("sha256").update(token).digest("hex"),
        id,
      ),
    ]),
  ]);
  const url = new URL("/api/live?q=1&ui=simple&probe=1", base);
  url.protocol = "ws:";
  async function connect({ token }) {
    const ws = new WebSocket(url, {
      headers: { cookie: "__Host-ne3xs=" + token, Origin: base.origin },
    });
    t.after(() => ws.terminate());
    await once(ws, "open");
    const frames = on(ws, "message", { signal: AbortSignal.timeout(15000) });
    const next = async () => JSON.parse((await frames.next()).value[0]);
    return { ws, next };
  }
  const readers = await Promise.all([a, b].map(connect));
  await Promise.all(
    readers.map(async (r, i) => {
      r.ws.send(JSON.stringify([i + 1, 0, 0]));
      const frames = [await r.next(), await r.next()];
      assert(frames.some(([id]) => id === "local"));
      const [, status, body] = frames.find(([id]) => id === i + 1);
      assert.equal(status, 200);
      assert.deepEqual(body.full.prompts, []);
      r.version = body.v;
    }),
  );
  const activity = () =>
    sql(
      `select id,seen,
    (select sum(n) from limits where k like users.id||':r%') reads
    from users where id in (?,?) order by id`,
      a.id,
      b.id,
    )
      .all()
      .then((x) => x.results);
  const initial = await activity();
  assert.deepEqual(
    initial.map((x) => x.reads),
    [1, 1],
  );
  await Promise.all(
    readers.map(async (r, i) => {
      const proof = await r.next();
      assert.deepEqual(proof.slice(0, 2), ["quiet", i + 1]);
      assert.equal(proof.length, 3);
      assert(
        Number.isSafeInteger(proof[2]) && proof[2] > 5000 && proof[2] <= 20000,
      );
    }),
  );
  const p = uuid();
  await db.batch([
    sql(
      "insert into prompts values(?,?,'post','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)",
      p,
      owner.id,
    ),
    sql("insert into assignments values(?,?,'alias',unixepoch(),0)", p, a.id),
    sql("delete from sessions where u=?", b.id),
  ]);
  for (const r of readers) assert.deepEqual(await r.next(), ["dirty"]);
  assert.deepEqual(await activity(), initial);
  assert.equal(
    (await sql("select sum(hits) n from request_meter").first()).n,
    2,
  );
  for (const [i, r] of readers.entries())
    r.ws.send(JSON.stringify([i + 3, 0, r.version]));
  const [[id, status, delta], [other, denied, error]] = await Promise.all(
    readers.map((r) => r.next()),
  );
  assert.deepEqual([id, status, other, denied], [3, 200, 4, 401]);
  assert.deepEqual(
    (delta.full?.prompts ?? delta.p).map((x) => x.id),
    [p],
  );
  assert(!JSON.stringify(error).includes(p));
});
