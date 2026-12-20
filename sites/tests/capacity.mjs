// Offline size fixture. No production data or runtime schema changes.
import { database } from "./db.mjs";
import { randomUUID as id, randomBytes } from "node:crypto";
import { budget } from "../nexus/economy.mjs";
import assert from "node:assert/strict";
const db = database().raw,
  q = (s) => db.prepare(s),
  run = (s) => db.exec(s);
const bytes = () =>
  q("pragma page_count").get().page_count *
  q("pragma page_size").get().page_size;
const users = Array.from({ length: 500 }, () => id());
const compact = () => randomBytes(16).toString("base64").slice(0, 22);
const move = q("insert into movements values(?,?,?,?,?,?,?,?,?)");
const start = bytes();
run("begin");
for (const u of users) {
  q("insert into users(id,created,age) values(?,0,1)").run(u);
  q("insert into keys values(?,?,?,0)").run(id(), u, "a".repeat(160));
  q("insert into sessions values(?,?,?)").run(
    "a".repeat(28) + id(),
    u,
    1800000000,
  );
  move.run(compact(), "mint", u, 20000000, "grant", null, null, 0, null);
}
for (let d = 0; d < 365; d++) {
  for (let i = 0; i < 500; i++) {
    const u = users[i],
      v = users[(i + 1 + 2 * d) % 500],
      p = id(),
      r = id(),
      t = 86400 * d + 100 * i;
    move.run(compact(), u, "sink", 1000000, "utility", p, null, t, u);
    if ((i + d) % 2 === 0)
      move.run(compact(), "mint", v, 2000000, "mine", p, r, t + 60, u);
    if (d < 356) continue;
    q(
      "insert into prompts values(?,?,?,'[]','ja','','adaptive',3,0,?,?,0)",
    ).run(p, u, d >= 363 ? "旅".repeat(120) : "", t, t + 86400);
    for (let j = 1; j <= 3; j++)
      q("insert into assignments values(?,?,?,?,0)").run(
        p,
        users[(i + j + 2 * d) % 500],
        "Human #" + j.toString(16).padStart(4, "0"),
        t,
      );
    q("insert into responses values(?,?,?,?,?,5,0)").run(
      r,
      p,
      v,
      d >= 363 ? "海".repeat(350) : "",
      t + 60,
    );
    if (d >= 363)
      for (let j = 0; j < 5; j++)
        q("insert into idempotency_keys values(?,?,?,?,?)").run(
          u,
          id(),
          "b".repeat(64),
          JSON.stringify({ id: p }),
          t,
        );
    if (d === 364)
      q("insert into user_events(u,p,at) values(?,?,?)").run(u, p, t);
  }
  if ([29, 179, 355, 364].includes(d))
    console.log("day", d + 1, "fixture bytes", bytes() - start);
}
run("commit");
assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n, 0);
assert.equal(
  q("select count(*) n from wallets where available_micro_emp<0").get().n,
  0,
);
const size = 11638976 + bytes() - start;
console.log(
  "rows",
  q("select count(*) n from movements").get().n,
  "total bytes",
  size,
);
for (const per of [3, 4, 5, 6, 7, 8, 10, 12]) {
  for (const fallback of [0, 0.05, 0.1, 0.2]) {
    const hits = Math.ceil(31 * 500 * (per + fallback * 75));
    const cost = hits * 0.00015 + (size * 150) / 2 ** 30;
    console.log(
      per,
      fallback,
      hits,
      cost.toFixed(2),
      budget(hits, size, new Date("2027-01-31")),
    );
  }
}
