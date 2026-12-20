// Exercise the actual built Worker against a disposable SQLite database.
import worker from "../dist/worker.mjs";
import { database } from "./db.mjs";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const DB = database(),
  q = (s) => DB.raw.prepare(s);
function actor(mode) {
  const user = randomUUID(),
    token = randomUUID();
  q(
    "insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,?,unixepoch())",
  ).run(user, mode);
  q("insert into sessions values(?,?,unixepoch()+600)").run(
    createHash("sha256").update(token).digest("hex"),
    user,
  );
  return async (path = "sync/events", body) => {
    const res = await worker.fetch(
      new Request("https://example.org/api/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          cookie: "__Host-ne3xs=" + token,
          Origin: "https://example.org",
          "X-NE3XS-Client": "1",
          "Idempotency-Key": randomUUID(),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
      { DB },
    );
    const v = await res.json();
    assert.equal(res.status, 200, JSON.stringify(v));
    return v;
  };
}
const ask = actor("ask"),
  original = actor("answer");
let late,
  reference = {},
  history = [];
for (let i = 1; i <= 20; i++) {
  if (i === 6) late = actor("answer");
  const body = i === 1 ? "横浜から車なし、予算3万円" : "Q" + i;
  const { id } = await ask("prompt", {
    body,
    lang: "ja",
    context: [],
    tag: "",
    n: 3,
    kind: "adaptive",
    priority: 0,
    bounty: 0,
    days: 1,
    ...reference,
  });
  const selected = late || original;
  const view = await selected();
  const current = view.prompts.find((p) => p.id === id);
  assert.ok(current);
  assert.deepEqual(
    JSON.parse(current.context),
    history.length <= 32
      ? history
      : [...history.slice(0, 2), ...history.slice(-30)],
  );
  assert.equal(current.trimmed, Number(i > 17));
  if (i === 6) {
    assert.equal(view.prompts.length, 1);
    await original("reply", { p: id, body: "unselected sibling", ask: 0 });
  }
  const answer = "A" + i;
  await selected("reply", { p: id, body: answer, ask: 0 });
  const reply = (await ask()).replies.find(
    (r) => r.p === id && r.body === answer,
  );
  reference = { follow: reply.id, parent: id, inherit: true };
  history.push(body, answer);
}
console.log(
  "PASS 20 exchanges, late join at 6, exact path, no sibling, 32-entry rollover and root preserved",
);
