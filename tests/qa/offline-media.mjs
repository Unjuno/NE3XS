// npm run build && node --test tests/qa/offline-media.mjs
// Real compiled Worker, isolated Miniflare D1/R2, synthetic users and sessions.
// The only session creation shortcut stands in for a successful passkey login.
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { share } from "../../nexus/links.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";
import { workerFixture } from "./worker-fixture.mjs";

const origin = "https://example.org";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const jpeg = Buffer.from(share, "base64");
const audio = Buffer.alloc(32044); // One second of silent 16 kHz mono PCM.
[
  0x46464952, 32036, 0x45564157, 0x20746d66, 16, 65537, 16000, 32000, 1048578,
  0x61746164, 32000,
].forEach((word, i) => audio.writeUInt32LE(word, i * 4));
const url = (post, slot) => "files?post=" + post + "&slot=" + slot;

async function setup(t) {
  const { db, mf } = await workerFixture(checkpoint);
  t.after(() => mf.dispose());
  await migrateD1(db);
  const bucket = await mf.getR2Bucket("BUCKET");
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  const owner = uuid(),
    responder = uuid(),
    other = uuid();
  for (const id of [owner, responder, other])
    await q(
      "insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,'ask',0)",
      id,
    ).run();
  async function login(id) {
    const token = uuid();
    await q(
      "insert into sessions values(?,?,unixepoch()+600)",
      sha(token),
      id,
    ).run();
    return token;
  }
  async function request(token, route, status, body, sizes) {
    const headers = {
      Origin: origin,
      cookie: "__Host-ne3xs=" + token,
      "X-NE3XS-Client": "1",
      "X-NE3XS-UI": "simple",
      "Idempotency-Key": uuid(),
      "Content-Type": sizes ? "application/octet-stream" : "application/json",
    };
    if (sizes) headers["X-NE3XS-Parts"] = sizes;
    const res = await mf.dispatchFetch(origin + "/api/" + route, {
      headers,
      method: body ? "POST" : "GET",
      body: sizes ? body : JSON.stringify(body),
    });
    assert.equal(res.status, status, route.split("?")[0]);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    if (route.startsWith("files?") && status === 200) return res;
    return res.json();
  }
  const post = (token, path, body) => request(token, path, 200, body);
  const sync = (token) => request(token, "sync/events", 200);
  async function offline(id, token) {
    await post(token, "logout", {});
    assert.equal(
      (await q("select count(*) n from sessions where u=?", id).first()).n,
      0,
    );
    await request(token, "sync/events", 401);
    // Also age the presence heartbeat past the 45-second routing lease.
    await q("update users set seen=unixepoch()-60 where id=?", id).run();
  }
  async function upload(token, parts) {
    const bundle = await request(
      token,
      "upload",
      200,
      Buffer.concat(parts),
      parts.map((p) => p.length).join(","),
    );
    assert.deepEqual(Object.keys(bundle).sort(), ["kinds", "token"]);
    const row = await q(
      "select post,expires-unixepoch() ttl from post_media where token=?",
      bundle.token,
    ).first();
    assert.equal(row.post, null);
    assert(row.ttl > 0 && row.ttl <= 900);
    for (const [i, bytes] of parts.entries()) {
      const stored = await bucket.get("posts/v1/" + bundle.token + "/" + i);
      assert.equal(stored.size, bytes.length + 28);
      const ciphertext = Buffer.from(await stored.arrayBuffer());
      assert.notEqual(sha(ciphertext.subarray(12, -16)), sha(bytes));
    }
    return bundle.token;
  }
  async function verify(token, item, parts) {
    assert.equal(
      item.media,
      parts.map((p) => (p === jpeg ? "i" : "a")).join(""),
    );
    const row = await q(
      `select m.expires, p.expires deadline, unixepoch() now
      from post_media m join prompts p on p.id=m.p where m.post=?`,
      item.id,
    ).first();
    assert(
      row.expires > row.now &&
        row.expires <= row.now + 86400 &&
        row.expires <= row.deadline,
    );
    for (const [i, bytes] of parts.entries()) {
      const res = await request(token, url(item.id, i), 200);
      assert.equal(
        res.headers.get("Content-Type"),
        bytes === jpeg ? "image/jpeg" : "audio/wav",
      );
      assert.equal(sha(Buffer.from(await res.arrayBuffer())), sha(bytes));
    }
    assert.equal(
      (await q("select expires from post_media where post=?", item.id).first())
        .expires,
      row.expires,
    );
  }

  // No responder session or assignment exists at submission. The first
  // delivery must be picked up by a later heartbeat without the sender.
  const sending = await login(owner);
  const prompt = await post(sending, "prompt", {
    body: "話を聞いてほしい",
    lang: "ja",
    tag: "",
    kind: "adaptive",
    n: 3,
    priority: 0,
    fee: 0,
    bounty: 0,
    days: 1,
    context: [],
    bundle: await upload(sending, [jpeg, audio]),
  });
  assert.equal(
    (await q("select count(*) n from assignments where p=?", prompt.id).first())
      .n,
    0,
  );
  await offline(owner, sending);
  const receiving = await login(responder);
  await post(receiving, "mode", { mode: "answer", lang: ["ja"], tags: "" });
  const inbox = await sync(receiving);
  assert.equal(inbox.prompts.length, 1);
  const [item] = inbox.prompts;
  assert.equal(item.id, prompt.id);
  assert.equal(item.body, "話を聞いてほしい");
  await verify(receiving, item, [jpeg, audio]);
  return {
    q,
    bucket,
    owner,
    responder,
    other,
    receiving,
    item,
    login,
    request,
    post,
    sync,
    offline,
    upload,
    verify,
  };
}

test("sender logout before first assignment and reply logout before owner reconnect preserve both media", async (t) => {
  const {
    q,
    owner,
    responder,
    other,
    receiving,
    item,
    login,
    request,
    post,
    sync,
    offline,
    upload,
    verify,
  } = await setup(t);
  const bystander = await login(other);
  await request(bystander, url(item.id, 0), 404);
  await offline(responder, receiving);
  await request(receiving, url(item.id, 1), 401);
  const back = await login(responder);
  await verify(back, (await sync(back)).prompts[0], [jpeg, audio]);
  const reply = await post(back, "reply", {
    p: item.id,
    body: "届いたよ",
    ask: 0,
    bundle: await upload(back, [audio, jpeg]),
  });
  await offline(responder, back);
  assert.equal(
    (
      await q(
        "select count(*) n from sessions where u in (?,?)",
        owner,
        responder,
      ).first()
    ).n,
    0,
  );
  await request(bystander, url(reply.id, 0), 404);
  const restored = await login(owner);
  const { replies } = await sync(restored);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].id, reply.id);
  assert.equal(replies[0].p, item.id);
  assert.equal(replies[0].body, "届いたよ");
  await verify(restored, replies[0], [audio, jpeg]);
  await post(restored, "block", { p: item.id, r: reply.id });
  await request(restored, url(reply.id, 0), 404);
  await request(await login(responder), url(item.id, 1), 404);
  assert.equal((await q("select count(*) n from movements").first()).n, 0);
});

test("skipping a received post revokes both slots while the sender remains offline", async (t) => {
  const { receiving, item, request, post, sync } = await setup(t);
  await post(receiving, "skip", { p: item.id });
  for (const slot of [0, 1]) await request(receiving, url(item.id, slot), 404);
  assert.equal((await sync(receiving)).prompts.length, 0);
});

test("expired slots are inaccessible before physical cleanup and are swept without the sender", async (t) => {
  const { q, bucket, receiving, other, item, login, request, sync } =
    await setup(t);
  // Advance only this test attachment's deadline, keeping the post alive.
  await q(
    "update post_media set expires=unixepoch() where post=?",
    item.id,
  ).run();
  for (const slot of [0, 1]) await request(receiving, url(item.id, slot), 404);
  assert.equal((await bucket.list()).objects.length, 2);
  await q("insert or replace into config values('gc',0)").run();
  await sync(await login(other)); // Worker may defer object cleanup.
  const end = Date.now() + 5000;
  while ((await q("select count(*) n from post_media").first()).n) {
    assert(Date.now() < end, "expired media was not reclaimed");
    await delay(25);
  }
  assert.equal((await bucket.list()).objects.length, 0);
  const [remaining] = (await sync(receiving)).prompts;
  assert.equal(remaining.id, item.id);
  assert.equal(remaining.body, item.body);
  assert.equal(Object.hasOwn(remaining, "media"), false);
});
