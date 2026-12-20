import { encoder } from "../nexus/socket.mjs";
import { api } from "../nexus/api.mjs";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { database } from "./db.mjs";
// Exercise the exact browser decoder without mounting the DOM.
const client = readFileSync("nexus/ui.js", "utf8");
const restore = Function(
  "let wire,wireVersion=0;" +
    client.slice(
      client.indexOf("function restoreFrame"),
      client.indexOf("let streamSocket"),
    ) +
    ";return restoreFrame",
)();
const diff = encoder();
const full = {
  local: "a",
  serverTime: 1000000000000,
  prompts: [
    { id: "q1", body: "old private" },
    { id: "q2", body: "keep" },
  ],
  replies: [],
  events: [],
  mode: "answer",
  balance: 10,
};
const cycle = async (v, b) => {
  const frame = JSON.parse(JSON.stringify(await diff(v, b)));
  assert.deepEqual(restore(frame), v);
  return frame;
};
assert.ok((await cycle(full, 0)).full);
assert.equal(typeof (await cycle(full, 1)), "number");
const added = {
  ...full,
  replies: [{ id: "r", body: "new" }],
  events: [{ id: 42, p: "q2" }],
};
const patch = await cycle(added, 1);
assert(!JSON.stringify(patch).includes("private"));
assert.equal(patch.r[0].body, "new");
const changed = {
  ...added,
  balance: 20,
  events: [],
  mode: "ask",
  prompts: [full.prompts[1]],
  replies: [],
};
assert.deepEqual((await cycle(changed, 2)).p, [1]);
assert.ok((await cycle(full, 0)).full);
assert.ok((await cycle({ ...full, local: "b" }, 4)).full);
assert.throws(() => restore({ b: 1, v: 6, p: [5] }));
const DB = database(),
  q = (s) => DB.raw.prepare(s);
function account() {
  const u = randomUUID(),
    token = randomUUID();
  q(
    "insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,'ask',unixepoch())",
  ).run(u);
  q("insert into sessions values(?,?,unixepoch()+600)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
  );
  return async (revision = "-") => {
    const r = await api(
      new Request("https://example.org/api/sync/events?cursor=0", {
        headers: {
          cookie: "__Host-ne3xs=" + token,
          "X-NE3XS-Client": "1",
          "X-NE3XS-Revision": revision,
        },
      }),
      { DB },
    );
    return r.json();
  };
}
const a = account(),
  b = account(),
  initial = await a();
assert(initial.revision);
assert.equal((await a(initial.revision)).unchanged, true);
assert.notEqual((await b(initial.revision)).local, initial.local);
q("update users set mode='idle'").run();
assert.equal((await a(initial.revision)).mode, "idle");
q("delete from sessions").run();
assert.equal((await a(initial.revision)).error, "LOGIN");
console.log(
  "PASS snapshot, no change, insert, delete, balance, stale version, account boundary, revocation",
);
const large = {
  ...full,
  prompts: Array.from({ length: 40 }, (_, j) => ({
    id: "q" + j,
    body: "山".repeat(500),
  })),
  replies: Array.from({ length: 300 }, (_, j) => ({
    id: "r" + j,
    body: "海".repeat(500),
  })),
};
const send = encoder();
await send(large, 0);
const times = [];
for (let i = 0; i < 100; i++) {
  const start = performance.now();
  assert.equal(typeof (await send(large, 1)), "number");
  times.push(performance.now() - start);
}
times.sort((a, b) => a - b);
console.log(
  "encode only 340 rows 100 iterations ms p50/p95",
  times[49],
  times[94],
);
