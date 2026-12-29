import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  q,
  a,
  b,
  c,
  d,
  root,
  call,
  sync,
  loadPersistedOpinion,
} from "./handoff-fixture.mjs";

const row = () =>
  q("select *,unixepoch() as clock from opinion_queue where p=?").get(root);
async function edit(actor, prompt = root) {
  const state = await call(
    actor,
    "sync/events?cursor=0&work=1&typing=" + prompt,
  );
  assert.equal(state.status, 200);
}

// The old queue has no current creation endpoint. Its persisted invitations
// retain their original deadline and can only be extended by the recipient.
await loadPersistedOpinion();
await sync(c);
const first = row();
assert.equal(first.recipient, c.u);
assert.equal(
  first.deadline,
  q("select at+300 deadline from assignments where p=? and u=?").get(root, c.u)
    .deadline,
);
assert.ok(first.deadline - first.clock >= 298);
await edit(c);
assert.equal(row().deadline, first.deadline);
q("update opinion_queue set deadline=unixepoch()+10 where p=?").run(root);
const before = row().deadline;
for (const actor of [a, b, d]) {
  await edit(actor);
  assert.equal(row().deadline, before);
}
await edit(c);
const renewed = row();
assert.ok(
  renewed.deadline - renewed.clock >= 29 &&
    renewed.deadline - renewed.clock <= 30,
);
assert.equal((await call(c, "sync/events?work=1")).status, 200);
assert.equal(row().deadline, renewed.deadline);
assert.equal(q("select count(*) n from composing where p=?").get(root).n, 0);
q("update opinion_queue set deadline=unixepoch()-1 where p=?").run(root);
await edit(c);
const expired = row();
assert.ok(expired.deadline < expired.clock);
const late = await call(c, "reply", {
  p: root,
  body: "期限後の回答です",
  ask: 0,
});
assert.equal(late.status, 409);
assert.equal(late.error, "CONFLICT");
assert.equal(
  q("select count(*) n from responses where p=? and u=?").get(root, c.u).n,
  0,
);
q("update users set seen=0 where id=?").run(d.u);
await sync(d);
assert.equal(row().recipient, d.u);
q("update prompts set expires=unixepoch()+15 where id=?").run(root);
q("update opinion_queue set deadline=unixepoch()+8 where p=?").run(root);
await edit(d);
assert.equal(
  row().deadline,
  q("select expires from prompts where id=?").get(root).expires,
);
assert.equal((await call(a, "close", { p: root })).status, 200);
assert.equal(row(), undefined);

// Ordinary adaptive posts use only a short composing signal. A server-owned
// assignment authorizes the signal, and the owner stops seeing it on expiry.
const prompt = randomUUID();
q(
  "insert into prompts values(?,?,'投稿','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+3600,0)",
).run(prompt, a.u);
q("insert into assignments values(?,?,'alias',unixepoch(),0)").run(prompt, b.u);
const composing = () => q("select * from composing where p=?").get(prompt);
const ownerView = async () => {
  const state = await call(a, "sync/events?cursor=0&wait=" + prompt);
  assert.equal(state.status, 200);
  return state.prompts.find((p) => p.id === prompt);
};
await edit(a, prompt);
assert.equal(composing(), undefined);
await edit(b, prompt);
const signal = composing();
assert.equal(signal.u, b.u);
assert.equal(signal.until_ts - signal.started, 6);
assert.equal((await ownerView()).writing, true);
assert.equal(q("select count(*) n from opinion_queue").get().n, 0);
q("update composing set until_ts=unixepoch()-1 where p=?").run(prompt);
const afterExpiry = await ownerView();
assert.equal(afterExpiry.id, prompt);
assert.ok(!afterExpiry.writing);
console.log(
  "PASS retired creation, historical 300s lease, recipient-only 30s renewal, late denial, reroute, ordinary 6s typing expiry",
);
