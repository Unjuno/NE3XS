// After npm run build, run node --test tests/qa/meter-paths.mjs.
// Exercise the compiled Worker in-process, with SQLite and an ephemeral object map.
// Count DB adapter calls, not network latency. Fixture and verification SQL are excluded.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import worker from "../../dist/server/index.js";
import { database } from "../db.mjs";
import { checkpoint, migrateSQLite } from "./schema.mjs";

const origin = "https://example.test";
const audio = Buffer.alloc(46);
[0x46464952, 38, 0x45564157, 0x20746d66, 16, 65537, 16000, 32000, 1048578, 0x61746164, 2]
  .forEach((value, i) => audio.writeUInt32LE(value, i * 4));

function setup(t, {loseQuotaResponse=false}={}) {
  const db = migrateSQLite(database(null, checkpoint));
  t.after(() => db.raw.close());
  const sql = s => db.raw.prepare(s);
  const hits = () => sql("select coalesce(sum(hits),0) n from request_meter").get().n;
  const trips = [];
  const DB = {
    prepare(text) {
      const stmt = db.prepare(text);
      const wrapped = {
        text, stmt,
        bind(...args) { stmt.bind(...args); return wrapped; },
      };
      for (const method of ["all", "first", "run"]) {
        wrapped[method] = (...args) => {
          trips.push([text]);
          return stmt[method](...args);
        };
      }
      return wrapped;
    },
    batch(items) {
      trips.push(items.map(item => item.text));
      const result = db.batch(items.map(item => item.stmt));
      if (loseQuotaResponse && items.some(item=>/insert into limits .*from sessions/i.test(item.text))) {
        loseQuotaResponse = false;
        throw Error("D1_ERROR: simulated lost response after quota commit");
      }
      return result;
    },
  };
  const objects = new Map();
  const BUCKET = {
    async put(key, data) { objects.set(key, Uint8Array.from(data)); },
    async get(key) { return objects.has(key) ? new Blob([objects.get(key)]) : null; },
    async delete(keys) { for (const key of keys) objects.delete(key); },
  };
  function actor() {
    const id = uuid(), token = uuid();
    sql("insert into users(id,created,age) values(?,unixepoch()-200000,1)").run(id);
    sql("insert into sessions values(?,?,unixepoch()+600)").run(
      createHash("sha256").update(token).digest("hex"), id);
    return {id, token};
  }
  const owner = actor(), reader = actor(), other = actor();
  const p = uuid(), r = uuid(), second = uuid();
  sql("insert into prompts values(?,?,'body','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0)")
    .run(p, owner.id);
  for (const [actor, reply] of [[reader, r], [other, second]]) {
    sql("insert into assignments values(?,?,?,unixepoch(),0)").run(p, actor.id, uuid());
    sql("insert into responses values(?,?,?,'reply',unixepoch(),null,0)").run(reply, p, actor.id);
  }
  const file = "files?post="+p+"&slot=0";
  async function request(path, status, {who=owner, key=uuid(), body, headers={}, paused=false,
    early=false, calls, error}={}) {
    const before = hits();
    trips.length = 0;
    const upload = path === "upload";
    const response = await worker.fetch(new Request(origin+"/api/"+path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin, "X-NE3XS-Client": "1", "Idempotency-Key": key,
        "Content-Type": upload ? "application/octet-stream" : "application/json",
        ...(who ? {cookie:"__Host-ne3xs="+who.token} : {}),
        ...(upload ? {"X-NE3XS-Parts":String(body.length)} : {}),
        ...headers,
      },
      body: upload ? body : JSON.stringify(body),
    }), {DB, BUCKET, FF_EMP_MUTATIONS_PAUSED:String(paused)});
    const data = response.headers.get("Content-Type")?.startsWith("application/json")
      ? await response.json() : Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, status, path+" "+JSON.stringify(data));
    if (error) assert.equal(data.error, error);
    assert.equal(hits(), before + 1, "exactly one hit for "+path);
    assert.equal(trips.length, calls, path+" D1 calls");
    assert.match(trips[0][0], /insert into request_meter/i);
    assert.equal(trips[0].length, 1, "meter must commit separately before quota");
    if (!early) assert.match(trips[1][0], /insert into limits .*from sessions/i);
    return data;
  }
  function audit(rewards) {
    assert.equal(sql("select count(*) n from movements").get().n, rewards);
    assert.equal(sql("select count(distinct r) n from movements where kind='view_reward' and amount=1000000")
      .get().n, rewards);
    assert.equal(sql("select coalesce(sum(delta_micro_emp),0) n from ledger_entries").get().n, 0);
    assert.equal(sql("select count(*) n from wallets where available_micro_emp<0 or reserved_micro_emp<0").get().n, 0);
    assert.deepEqual(sql("pragma foreign_key_check").all(), []);
    assert.equal(sql("pragma integrity_check").get().integrity_check, "ok");
  }
  return {sql, request, hits, audit, reader, owner, p, r, second, file, objects};
}

test("viewed, upload and files each meter once, including idempotent retry", async t => {
  const {sql, request, hits, audit, reader, p, r, second, file, objects} = setup(t);
  const key = uuid(), body = {r, also:[second]};
  await request("viewed", 200, {body, key, calls:3});
  await request("viewed", 200, {body, key, calls:2});
  await request("viewed", 200, {body:{r}, calls:3});
  const {token, kinds} = await request("upload", 200, {body:audio, calls:5});
  assert.equal(kinds, "a");
  assert.equal(objects.size, 1);
  sql("update post_media set post=?, p=? where token=?").run(p, p, token);
  assert.deepEqual(await request(file, 200, {who:reader, calls:3}), audio);
  assert.equal(hits(), 5);
  audit(2);
});

test("early rejections meter once without consuming an actor quota", async t => {
  const {sql, request, audit, file, objects} = setup(t);
  await request("viewed", 400, {body:{}, early:true, calls:1, error:"INVALID_INPUT"});
  await request("upload", 403, {body:audio, headers:{Origin:"https://invalid.test"},
    early:true, calls:1, error:"FORBIDDEN"});
  await request(file, 401, {who:null, early:true, calls:1, error:"LOGIN"});
  assert.equal(sql("select count(*) n from limits").get().n, 0);
  assert.equal(objects.size, 0);
  audit(0);
});

test("quota rejection and EMP pause charge one request but never reward or store", async t => {
  const {sql, request, audit, r, second, owner, file, objects} = setup(t);
  await request("viewed", 503, {body:{r}, paused:true, calls:2, error:"EMP_MUTATIONS_PAUSED"});
  const minute = Math.floor(Date.now()/60000);
  for (const n of [minute,minute+1]) {
    for (const [suffix,units] of [["w",59],["r",90]]) {
      sql("insert or replace into limits values(?,?,unixepoch()+120)").run(owner.id+":"+suffix+n, units);
    }
  }
  await request("viewed", 429, {body:{r, also:[second]}, calls:3, error:"QUEUE_SATURATED"});
  await request(file, 429, {calls:3, error:"QUEUE_SATURATED"});
  for (const n of [minute,minute+1]) {
    const key = owner.id+":w"+n;
    assert.equal(sql("select n from limits where k=?").get(key).n, 59);
    sql("update limits set n=60 where k=?").run(key);
  }
  await request("upload", 429, {body:audio, calls:3, error:"QUEUE_SATURATED"});
  assert.equal(sql("select count(*) n from post_media").get().n, 0);
  assert.equal(objects.size, 0);
  audit(0);
});

test("monthly pressure blocks upload using the newly metered budget", async t => {
  const {sql, request, audit, objects} = setup(t);
  const month = new Date().toISOString().slice(0,7);
  sql("insert into request_meter values(?,430000)").run(month);
  await request("upload", 503, {body:audio, calls:2, error:"MEDIA_UNAVAILABLE"});
  assert.equal(sql("select count(*) n from post_media").get().n, 0);
  assert.equal(sql("select count(*) n from limits where k like 'media:%'").get().n, 0);
  assert.equal(objects.size, 0);
  audit(0);
});

test("a rolled-back preflight leaves one meter hit and no quota or ledger effects", async t => {
  const {sql, request, audit, r} = setup(t);
  sql(`create trigger reject_quota before insert on limits begin
    select raise(abort,'QUEUE_SATURATED');
  end`).run();
  await request("viewed", 429, {body:{r}, calls:2, error:"QUEUE_SATURATED"});
  assert.equal(sql("select count(*) n from limits").get().n, 0);
  assert.equal(sql("select count(*) n from idempotency_keys").get().n, 0);
  audit(0);
});

test("a lost response after a committed quota batch never replays the meter", async t => {
  const {sql, request, audit, r, owner, hits} = setup(t, {loseQuotaResponse:true});
  const key = uuid();
  const body = {r};
  await request("viewed", 503, {body, key, calls:2, error:"UNAVAILABLE"});
  const charged = () => sql("select sum(n) n from limits where k like ?").get(owner.id+":w%").n;
  assert.equal(charged(), 1);
  assert.equal(sql("select count(*) n from idempotency_keys").get().n, 0);
  audit(0);
  await request("viewed", 200, {body, key, calls:3});
  assert.equal(charged(), 2);
  assert.equal(hits(), 2);
  audit(1);
});

test("an over-limit receipt retries next minute with the same key and pays once", async t => {
  const {sql, request, audit, r, second, owner, hits} = setup(t);
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const key = uuid(), body = {r, also:[second]};
  sql("insert into limits values(?,59,unixepoch()+120)")
    .run(owner.id+":w"+Math.floor(clock/60000));
  const denied = await request("viewed", 429, {body, key, calls:3, error:"QUEUE_SATURATED"});
  assert.equal(denied.limitReason, "write");
  audit(0);
  clock += 60000;
  await request("viewed", 200, {body, key, calls:3});
  await request("viewed", 200, {body, key, calls:2});
  assert.equal(hits(), 3);
  audit(2);
});
