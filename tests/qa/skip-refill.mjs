// node tests/qa/skip-refill.mjs — use the real handler and an isolated database.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { api } from "../../nexus/api.mjs";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

function setup(t) {
  const DB = migrateSQLite(database(null, checkpoint));
  const q = sql => DB.raw.prepare(sql);
  t.after(() => DB.raw.close());
  function user(mode = "ask", lang = "ja") {
    const id = randomUUID();
    q(`insert into users(id,created,age,mode,lang,seen,cap)
       values(?,unixepoch()-200000,1,?,?,unixepoch(),1)`).run(id, mode, lang);
    return id;
  }
  function question(owner, lang = "ja") {
    const id = randomUUID();
    q(`insert into prompts values(?,?,'question','[]',?,'','adaptive',
       10,0,unixepoch(),unixepoch()+600,0)`).run(id, owner, lang);
    return id;
  }
  const responder = user("answer"), first = question(user());
  q("insert into assignments values(?,?,'first',unixepoch(),0)").run(first, responder);
  const token = randomUUID(), origin = "https://example.org";
  q("insert into sessions values(?,?,unixepoch()+600)")
    .run(createHash("sha256").update(token).digest("hex"), responder);
  const headers = {
    Origin: origin, cookie: "__Host-ne3xs=" + token, "X-NE3XS-Client": "1",
    "X-NE3XS-UI": "simple", "Content-Type": "application/json",
    "Idempotency-Key": randomUUID(),
  };
  async function request(skip) {
    const response = await api(new Request(origin + (skip ? "/api/skip" : "/api/sync/events"), {
      headers, method: skip ? "POST" : "GET",
      body: skip ? JSON.stringify({ p: first }) : undefined,
    }), { DB });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  }
  const inbox = id => q("select p from assignments where u=? and skip=0").all(id).map(row => row.p);
  return { q, responder, first, user, question, inbox, skip: () => request(true), sync: () => request(false) };
}

test("skip releases the only slot and fills it before the next heartbeat", async t => {
  const { q, responder, first, user, question, inbox, skip, sync } = setup(t);
  const next = question(user());
  await skip();
  // Check before reading. A heartbeat during sync must not hide a missed refill.
  assert.deepEqual(inbox(responder), [next]);
  assert.equal(q("select skip from assignments where p=? and u=?").get(first, responder).skip, 1);
  assert.deepEqual((await sync()).prompts.map(p => p.id), [next]);
  await skip(); // Replay the same command receipt.
  assert.deepEqual(inbox(responder), [next]);
});

test("skip respects language, blocks in both directions, self and prior skips", async t => {
  const { q, responder, user, question, inbox, skip } = setup(t);
  const a = user(), b = user();
  q("insert into blocks values(?,?),(?,?)").run(responder, a, b, responder);
  const excluded = [question(a), question(b), question(responder), question(user(), "en")];
  // Put excluded questions in the oldest tier, ahead of the ordinary question.
  for (const p of excluded) q("update prompts set created=unixepoch()-1900 where id=?").run(p);
  const next = question(user());
  await skip();
  assert.deepEqual(inbox(responder), [next]);
});

test("the skipped question is still offered to another eligible reader", async t => {
  const { responder, first, user, inbox, skip } = setup(t);
  const other = user("answer");
  await skip();
  assert.deepEqual(inbox(other), [first]);
  assert.deepEqual(inbox(responder), []);
});
