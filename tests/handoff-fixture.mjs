import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import { checkpoint, migrateSQLite } from "./qa/schema.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
const DB = migrateSQLite(database(null, checkpoint)),
  q = (s) => DB.raw.prepare(s),
  now = Math.floor(Date.now() / 1000);
const persons = [];
for (let i = 0; i < 4; i++) {
  const u = id(),
    token = id();
  persons.push({ u, token });
  q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
    u,
    i === 3 ? now : now - 200000,
    i === 1 ? "answer" : "ask",
    0,
  );
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
  ).run(id(), u, now);
}
const [a, b, c, d] = persons;
async function call(
  who,
  path,
  body,
  key = id(),
  origin = "https://example.org",
) {
  let r = await api(
    new Request("https://example.org/api/" + path, {
      headers: {
        cookie: "__Host-ne3xs=" + who.token,
        "X-NE3XS-Client": "1",
        "content-type": "application/json",
        Origin: origin,
        "Idempotency-Key": key,
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    }),
    { DB },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = async (w) => {
  const state = await call(w, "sync/events");
  assert.equal(state.status, 200);
  return state;
};
q("update users set seen=unixepoch() where id=?").run(b.u);
const posted = await call(a, "prompt", {
  fee: 3,
  body: "休日の朝、気分を変えるなら何をする？",
  lang: "ja",
  tag: "travel",
  kind: "adaptive",
  context: [],
  bounty: 0,
  priority: 0,
  n: 3,
  days: 1,
});
assert.equal(posted.status, 200);
const root = posted.id;
assert.equal(
  (
    await call(b, "reply", {
      p: root,
      body: "川沿いを散歩して、朝の光を浴びます。",
      ask: 0,
    })
  ).status,
  200,
);
q("update users set mode='answer',seen=0 where id in (?,?)").run(c.u, d.u);
export { api, DB, q, persons, a, b, c, d, root, call, sync };

// The current client cannot create another opinion request. Upgrade and
// cleanup paths must still honor one already in storage for this thread.
export async function loadPersistedOpinion() {
  const request = q("select * from opinion_queue where p=?");
  const ledger = q("select count(*) n from movements");
  const entries = ledger.get().n;
  assert.equal(request.get(root), undefined);
  const denied = await call(a, "opinion", { p: root });
  assert.equal(denied.status, 404);
  assert.equal(denied.error, "NOT_FOUND");
  assert.equal(request.get(root), undefined);
  assert.equal(ledger.get().n, entries);
  q("insert into opinion_queue(p,requested) values(?,unixepoch())").run(root);
  assert.equal(request.get(root).recipient, null);
  assert.equal(request.get(root).deadline, null);
}
