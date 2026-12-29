// Local TLS endpoint for flow.py release. Serve the compiled module directly.
// No per-request bindings, account seeding, API substitutes or test routes.
import { Miniflare, Log, LogLevel } from "miniflare";
import { readFileSync, globSync } from "node:fs";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { join } from "node:path";

const cfg = JSON.parse(readFileSync("dist/server/wrangler.json"));
const files = globSync("dist/server/**/*.js").sort();
const entry = "dist/server/index.js";
assert(files.includes(entry));
const mf = new Miniflare({
  host: "127.0.0.1", port: 0,
  httpsKeyPath: join(process.argv[2], "key"),
  httpsCertPath: join(process.argv[2], "cert"),
  log: new Log(LogLevel.ERROR),
  handleRuntimeStdio(out, err) {
    for (const pipe of [out, err]) pipe.pipe(process.stderr, { end: false });
  },
  modulesRoot: "dist/server",
  modules: [entry, ...files.filter(f => f !== entry)].map(path => ({ type: "ESModule", path })),
  compatibilityDate: cfg.compatibility_date,
  compatibilityFlags: cfg.compatibility_flags,
  d1Databases: ["DB"], r2Buckets: ["BUCKET"],
});
try {
  const url = await mf.ready;
  assert.equal(url.protocol, "https:");
  assert.equal(url.hostname, "127.0.0.1");
  const db = await mf.getD1Database("DB");
  const sql = globSync("dist/.openai/drizzle/[0-9][0-9][0-9][0-9]_*.sql").sort();
  assert(sql.length >= 49);
  for (const path of sql) {
    const parts = readFileSync(path, "utf8").split("--> statement-breakpoint");
    for (const part of parts) if (part.trim()) await db.prepare(part.trim()).run();
  }
  console.log(url.port);
  for await (const line of createInterface({ input: process.stdin })) {
    assert.equal(line, "audit");
    const row = await db.prepare(`select
      (select count(*) from users where active=1) accounts,
      (select count(distinct u) from keys) owners,
      (select count(distinct u) from sessions where expires>unixepoch()) signedIn,
      (select count(*) from prompts) prompts,
      (select count(*) from responses) answers,
      (select count(*) from movements where kind='view_reward') rewards,
      (select count(distinct r) from movements where kind='view_reward') uniqueRewards,
      (select coalesce(sum(delta_micro_emp),0) from ledger_entries) net,
      (select coalesce(sum(available_micro_emp),0) from wallets) wallets,
      (select min(available_micro_emp) from wallets) low,
      (select sum(hits) from request_meter) hits`).first();
    console.log(JSON.stringify(row));
  }
} finally {
  await mf.dispose();
}
