import { singleWorker } from "../worker-options.mjs";
// From the repo root, after npm run build:
// node tests/qa/worker-sync.mjs dist 1000
// The compiled Worker runs in workerd. No live database, accounts or network.
// This is a simultaneous empty HTTP sync, not WebSocket reconnect or reply time.
import { Miniflare } from "miniflare";
import { database } from "../db.mjs";
import { migrateSQLite, checkpoint } from "./schema.mjs";
import { randomUUID as uuid, createHash, createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";

const home = process.argv[2] ?? "dist",
  count = Number(process.argv[3] ?? 104);
assert(Number.isSafeInteger(count) && count > 0 && count <= 2000);
const cfg = JSON.parse(readFileSync(home + "/server/wrangler.json"));
const mf = new Miniflare(singleWorker({
  modules: true,
  modulesRoot: home + "/server",
  host: "127.0.0.1",
  scriptPath: home + "/server/index.js",
  modulesRules: [{ type: "ESModule", include: ["**/*.js"] }],
  compatibilityDate: cfg.compatibility_date,
  compatibilityFlags: cfg.compatibility_flags,
  d1Databases: ["DB"],
  r2Buckets: ["BUCKET"],
}));
const sha = (value) => createHash("sha256").update(value).digest("hex");
const secret = uuid() + uuid();
const mac = (value) => createHmac("sha256", secret).update(value).digest("hex");
const actors = Array.from({ length: count }, (_, i) => ({
  u: uuid(),
  token: uuid(),
  tag: "account-" + i,
}));

async function seed(db) {
  const raw = migrateSQLite(database(null, checkpoint)).raw;
  const defs = raw
    .prepare(
      "select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by case type when 'table' then 0 when 'index' then 1 when 'view' then 2 else 3 end,rowid",
    )
    .all();
  await db.batch(defs.map((row) => db.prepare(row.sql)));
  for (const { k, v } of raw.prepare("select k,v from config").all())
    await db.prepare("insert into config values(?,?)").bind(k, v).run();
  raw.close();
  await db.prepare("insert into secrets values('alias',?)").bind(secret).run();
  for (let i = 0; i < actors.length; i += 32)
    await db.batch(
      actors
        .slice(i, i + 32)
        .flatMap(({ u, token, tag }) => [
          db
            .prepare(
              "insert into users(id,created,age,mode,lang,tags,seen) values(?,unixepoch(),1,'answer','ja',?,unixepoch())",
            )
            .bind(u, tag),
          db
            .prepare("insert into sessions values(?,?,unixepoch()+600)")
            .bind(sha(token), u),
        ]),
    );
}
async function check({ u, token, tag }) {
  const r = await mf.dispatchFetch("https://example.test/api/sync/events", {
    headers: {
      cookie: "__Host-ne3xs=" + token,
      "X-NE3XS-Client": "1",
      "X-NE3XS-UI": "simple",
    },
  });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.tags, tag);
  assert.equal(body.local, mac("local:" + u));
  assert.equal(body.tabScope, mac("tabs:" + sha(token)));
  assert.deepEqual(body.prompts, []);
  assert.deepEqual(body.replies, []);
}
try {
  const db = await mf.getD1Database("DB");
  await seed(db);
  for (let trial = 1; trial <= 3; trial++) {
    await db.prepare("update users set seen=unixepoch()").run();
    const start = performance.now();
    await Promise.all(actors.map(check));
    const durationMs = Math.round(performance.now() - start);
    const { hits, total, bad } = await db
      .prepare(
        `select
      (select sum(hits) from request_meter) hits,
      (select sum(n) from limits) total,
      (select count(*) from users where coalesce((select sum(n) from limits where k like users.id||':r%'),0)<>?) bad`,
      )
      .bind(trial)
      .first();
    assert.equal(hits, trial * count);
    assert.equal(total, trial * count);
    assert.equal(bad, 0);
    console.log(
      JSON.stringify({
        home,
        count,
        trial,
        durationMs,
        hits,
        total,
        bad,
        cpu: cpus()[0].model,
        node: process.version,
      }),
    );
  }
} finally {
  await mf.dispose();
}
