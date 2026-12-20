import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
export function database() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(readFileSync("drizzle/0001_nexus.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0002_branches.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0003_asker.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0006_peer.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0007_delivery.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0008_access.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0009_follow_routes.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0010_context.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0011_context_plans.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0012_dag.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0013_economy.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0014_owner_daily.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0015_monthly.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0016_support.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0017_sync_revisions.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0018_first_delivery.sql", "utf8"));
  raw.exec(readFileSync("drizzle/0019_composing.sql","utf8"));
  raw.exec(readFileSync("drizzle/0020_routing.sql","utf8"));
  return {
    raw,
    prepare(s) {
      let q = raw.prepare(s),
        a = [];
      return {
        isRead: /^\s*(select|with)\b|\breturning\b/i.test(s),
        bind(...v) {
          a = v;
          return this;
        },
        first() {
          return q.get(...a);
        },
        all() {
          return { results: q.all(...a) };
        },
        run() {
          return q.run(...a);
        },
      };
    },
    batch(tx) {
      raw.exec("BEGIN IMMEDIATE");
      try {
        let r = tx.map((q) => (q.isRead ? q.all() : q.run()));
        raw.exec("COMMIT");
        return r;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
