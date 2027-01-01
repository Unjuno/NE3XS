// node --test tests/qa/probe-rows.mjs after npm run build.
// Exercise the shipped query on local D1 and measure its four real timers.
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { rememberQuiet, watchQuiet } from "../../nexus/quiet.mjs";
import { workerFixture } from "./worker-fixture.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

test("idle D1 checks skip repeated membership reads, but recheck a revoked session", async (t) => {
  const { mf, db } = await workerFixture(checkpoint);
  t.after(() => mf.dispose());
  await migrateD1(db);
  const actors = Array.from({ length: 64 }, () => ({
    id: randomUUID(),
    sid: randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", ""),
    frames: [],
  }));
  await db.batch([
    db.prepare("insert or replace into config values('gc',unixepoch()+900)"),
    db
      .prepare(
        "insert into users(id,created,age,mode,seen) select value,unixepoch()-90000,1,'answer',unixepoch() from json_each(?)",
      )
      .bind(JSON.stringify(actors.map((a) => a.id))),
    db
      .prepare(
        "insert into sessions select key,value,unixepoch()+600 from json_each(?)",
      )
      .bind(
        JSON.stringify(Object.fromEntries(actors.map((a) => [a.sid, a.id]))),
      ),
  ]);
  const reads = [],
    writes = [],
    jobs = [];
  // Exercise a delay longer than the read deadline but shorter than
  // the 3900 ms interval. Require both writes before the next SQL read.
  const changes = [], durations = [];
  let completed = 0, failure;
  function scheduleChange(ms, write) {
    changes.push(delay(ms).then(write).then(
      () => { completed++; },
      error => { failure = error; },
    ));
  }
  const DB = {
    prepare(text) {
      const statement = db.prepare(text);
      return {
        bind(...args) {
          return {
            async first() {
              if (failure) throw failure;
              assert.equal(completed, changes.length, "fixture write missed the next probe");
              const started = performance.now();
              const result = await statement.bind(...args).all();
              durations.push(Math.round(performance.now() - started));
              reads.push(result.meta.rows_read);
              writes.push(result.meta.rows_written);
              // Model other requests between probes. Awaiting their writes here
              // wrongly charged the fixture to the 900 ms read deadline.
              if (reads.length === 2)
                scheduleChange(0, () => db.prepare("update users set seen=unixepoch()").run());
              if (reads.length === 3)
                scheduleChange(1050, () => db
                  .prepare("delete from sessions where id=?")
                  .bind(actors[0].sid)
                  .run());
              return result.results[0];
            },
          };
        },
      };
    },
  };
  const env = {
    DB,
    pressure: 0,
    headroom: { read: () => ({ goal: 1 }) },
    feed: { localHint: true },
    defer: (job) => jobs.push(job),
  };
  const now = Math.floor(Date.now() / 1000);
  for (const a of actors) {
    const stream = { stamp: "empty" };
    rememberQuiet(
      stream,
      a.sid,
      {
        id: a.id,
        mode: "answer",
        seen: now,
        created: now - 90000,
        premium: 0,
        erased: 0,
        stream_rev: 0,
        lang: "ja",
        tags: "",
        cap: 3,
      },
      { pressure: 0, prompts: [], replies: [], history: [], events: [] },
      now,
    );
    watchQuiet({ ...env, socketActor: a.id }, stream, Date.now(), (n) =>
      a.frames.push(n),
    );
  }
  assert.equal(jobs.length, 1);
  await Promise.all(jobs);
  await Promise.all(changes);
  if (failure) throw failure;
  assert.equal(completed, 2);
  // The leader finishes before the individual socket timers consume
  // the final result. Never acknowledge a missing frame as success.
  const deadline = Date.now() + 1200;
  while (actors.some(a => a.frames.length < 4) && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 10));
  t.diagnostic(JSON.stringify({ actors: actors.length, reads, writes, readMs: durations }));
  assert.deepEqual(writes, [0, 0, 0, 0]);
  assert(reads[0] > reads[1] && reads[1] === reads[2] && reads[3] > reads[2]);
  assert(
    actors.every(
      (a) =>
        a.frames.length === 4 && a.frames.slice(0, 3).every((n) => n > 5000),
    ),
  );
  assert.equal(actors[0].frames[3], 0);
  assert(actors.slice(1).every((a) => a.frames[3] > 5000));
});
