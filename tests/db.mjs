import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
export function database(file,version=43) {
  const raw = new DatabaseSync(file ?? ":memory:", {timeout:15000});
  if (!file) {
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
  raw.exec(readFileSync("drizzle/0021_emp_replica.sql","utf8"));
  raw.exec(readFileSync("drizzle/0022_emp_checkpoint.sql","utf8"));
  raw.exec(readFileSync("drizzle/0023_wait_credit.sql","utf8"));
  raw.exec(readFileSync("drizzle/0024_wait_pressure.sql","utf8"));
  raw.exec(readFileSync("drizzle/0025_wait_lottery.sql","utf8"));
  raw.exec(readFileSync("drizzle/0026_boost_goal.sql","utf8"));
  raw.exec(readFileSync("drizzle/0027_metered.sql","utf8"));
  raw.exec(readFileSync("drizzle/0028_extra_share.sql","utf8"));
  raw.exec(readFileSync("drizzle/0029_issuance.sql","utf8"));
  raw.exec(readFileSync("drizzle/0030_opinion.sql","utf8"));
  if(version>=31)raw.exec(readFileSync("drizzle/0031_row_changes.sql","utf8"));
  if(version>=32)raw.exec(readFileSync("drizzle/0032_account_cleanup.sql","utf8"));
  if(version>=34)raw.exec(readFileSync("drizzle/0034_view_award.sql","utf8"));
  if(version>=35)raw.exec(readFileSync("drizzle/0035_extra_slot.sql","utf8"));
  if(version>=36)raw.exec(readFileSync("drizzle/0036_priority_slot.sql","utf8"));
  if(version>=37)raw.exec(readFileSync("drizzle/0037_priority_bonus.sql","utf8"));
  if(version>=38)raw.exec(readFileSync("drizzle/0038_first_question.sql","utf8"));
  if(version>=33)raw.exec(readFileSync("drizzle/0033_post_media.sql","utf8"));
  if(version>=39)raw.exec(readFileSync("drizzle/0039_market.sql","utf8"));
  if(version>=40)raw.exec(readFileSync("drizzle/0040_receipts.sql","utf8"));
  if(version>=41)raw.exec(readFileSync("drizzle/0041_incremental.sql","utf8"));
  if(version>=42)raw.exec(readFileSync("drizzle/0042_compact.sql","utf8"));
  if(version>=43)raw.exec(readFileSync("drizzle/0043_feed.sql","utf8"));
  }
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
