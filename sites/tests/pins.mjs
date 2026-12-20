// Exercise the actual built Worker against a disposable SQLite database.
import worker from "../dist/worker.mjs";
import { database } from "./db.mjs";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const DB = database(),
  q = (s) => DB.raw.prepare(s);
function actor(mode, credit = 0) {
  const user = randomUUID(),
    token = randomUUID();
  q(
    "insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,?,unixepoch())",
  ).run(user, mode);
  q("insert into sessions values(?,?,unixepoch()+600)").run(
    createHash("sha256").update(token).digest("hex"),
    user,
  );
  if (credit)
    q(
      "insert into movements values(?,'mint',?,?,'grant',null,null,unixepoch(),null)",
    ).run(randomUUID(), user, credit * 1e6);
  return async (
    path = "sync/events",
    body,
    status = 200,
    key = randomUUID(),
  ) => {
    const res = await worker.fetch(
      new Request("https://example.org/api/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          cookie: "__Host-ne3xs=" + token,
          Origin: "https://example.org",
          "X-NE3XS-Client": "1",
          "Idempotency-Key": key,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
      { DB },
    );
    const v = await res.json();
    assert.equal(res.status, status, JSON.stringify(v));
    return v;
  };
}
import { planContext } from "../nexus/context.mjs";
const huge = ["猫".repeat(6000), "旅".repeat(6000)];
assert.equal(planContext([huge], [0], 0), null);
assert.deepEqual(planContext([huge], [0], 1).items, huge);
const ask = actor("ask", 8),
  original = actor("answer");
let late,
  ref = {},
  history = [];
const prompt = {
  lang: "ja",
  kind: "adaptive",
  context: [],
  tag: "",
  priority: 0,
  bounty: 0,
  n: 3,
  days: 1,
};
for (let i = 1; i <= 37; i++) {
  if (i === 20) late = actor("answer");
  const tier = i >= 35 ? 2 : i >= 20 ? 1 : 0;
  const price = i === 20 ? 3 : i === 35 ? 5 : 0;
  const plan = { tier, pins: i >= 3 ? [1] : [], price };
  const body = "Q" + i;
  const packet = { ...prompt, ...ref, body, ...(i > 1 ? { plan } : {}) };
  if (price)
    await ask("prompt", { ...packet, plan: { ...plan, price: 0 } }, 400);
  const key = randomUUID();
  const { id } = await ask("prompt", packet, 200, key);
  if (price) assert.equal((await ask("prompt", packet, 200, key)).id, id);
  const respondent = late || original;
  const view = await respondent(),
    p = view.prompts.find((x) => x.id === id);
  const size = [32, 64, 128][tier];
  const expected =
    history.length <= size
      ? history
      : [...history.slice(0, 4), ...history.slice(4 - size)];
  assert.deepEqual(JSON.parse(p.context), expected);
  if (i >= 3) assert.deepEqual(JSON.parse(p.pinned), [1]);
  assert.equal(p.level, tier);
  if (i === 20) assert.equal(view.prompts.length, 1);
  await respondent("reply", { body: "A" + i, p: id, ask: 0 });
  const state = await ask();
  assert.equal(state.balance, [8, 5, 0][tier] * 1e6);
  const reply = state.replies.find((r) => r.p === id);
  ref = { inherit: true, parent: id, follow: reply.id };
  history.push(body, "A" + i);
  if (i === 19 || i === 34) {
    const path = "context/path?p=" + id + "&r=" + reply.id;
    await original(path, undefined, 404);
    assert.deepEqual((await ask(path)).turns.flat(), history);
  }
}
assert.equal(
  q("select count(*) n from movements where kind='utility'").get().n,
  2,
);
const poor = actor("ask");
const root = (await poor("prompt", { ...prompt, body: "budget" })).id;
const selected = (await original()).prompts.some((x) => x.id === root)
  ? original
  : late;
await selected("reply", { body: "answer", p: root, ask: 0 });
const follow = (await poor()).replies.find((r) => r.p === root).id;
const rejected = await poor(
  "prompt",
  {
    ...prompt,
    body: "next",
    parent: root,
    follow,
    inherit: true,
    plan: { tier: 1, pins: [], price: 3 },
  },
  409,
);
assert.equal(rejected.error, "INSUFFICIENT_EMP");
assert.equal(
  q("select count(*) n from branches where parent=?").get(root).n,
  0,
);
console.log(
  "PASS pinned path, 37 turns, late join, restoration, 3 + 5 EMP, replay, forged price, oversize pin, isolation, rollback",
);
// A paid branch does not expand its sibling. Persist exact full strings for a clipped pair.
const longAsk = actor("ask", 16);
const bigPrompt = await longAsk("prompt", { ...prompt, body: huge[0] });
const writer = (await original()).prompts.some((x) => x.id === bigPrompt.id)
  ? original
  : late;
await writer("reply", { p: bigPrompt.id, body: huge[1], ask: 0 });
const baseReply = (await longAsk()).replies.find((r) => r.p === bigPrompt.id);
const fork = {
  ...prompt,
  body: "Large pair",
  parent: bigPrompt.id,
  follow: baseReply.id,
  inherit: true,
};
await longAsk(
  "prompt",
  { ...fork, plan: { tier: 0, pins: [0], price: 0 } },
  400,
);
const clipped = await longAsk("prompt", {
  ...fork,
  plan: { tier: 0, pins: [], price: 0 },
});
const expanded = await longAsk("prompt", {
  ...fork,
  plan: { tier: 2, pins: [0], price: 8 },
});
const ownerView = await longAsk();
assert.equal(ownerView.balance, 8e6);
assert.deepEqual(
  JSON.parse(ownerView.prompts.find((x) => x.id === expanded.id).context),
  huge,
);
assert.equal(ownerView.prompts.find((x) => x.id === clipped.id).level, 0);
await writer("reply", { body: "nested", p: clipped.id, ask: 0 });
const nested = (await longAsk()).replies.find((r) => r.p === clipped.id);
assert.deepEqual(
  (await longAsk("context/path?p=" + clipped.id + "&r=" + nested.id)).turns,
  [huge, ["Large pair", "nested"]],
);
const manual = await longAsk("prompt", {
  ...prompt,
  body: "manual",
  context: Array(65).fill("quote"),
  ultra: true,
});
assert.ok(manual.id);
assert.equal((await longAsk()).balance, 0);
const full = Array.from({ length: 65 }, (_, i) => ["budget" + i, "reply" + i]);
const rolled = planContext(full, [1], 2);
assert.deepEqual(rolled.indices, [
  0,
  1,
  ...Array.from({ length: 62 }, (_, i) => i + 3),
]);
assert.equal(rolled.stored.length, 64);
console.log(
  "PASS direct Ultra, siblings, clipped UTF-8 recovery, manual quotes and 65th pair",
);
