// One site's conservative estimate. Not a provider billing cap.
export function budget(hits, bytes, date = new Date()) {
  const monthDays = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const spent = hits * 0.00015,
    room = 75 - (150 * bytes) / 2 ** 30;
  const ratio = room <= 0 ? 1 : spent / room;
  const pace = (ratio * monthDays) / Math.min(monthDays, date.getUTCDate() + 1);
  return ratio >= 0.85
    ? 3
    : ratio >= 0.72 || pace >= 1.4
      ? 2
      : ratio >= 0.55 || pace >= 0.8
        ? 1
        : 0;
}
// Worker-local evidence only. These thresholds are NE3XS policy, not provider quotas.
let lastBudgetNotice = "", noticeAt = 0;
export function measuredBudget(hits, bytes, date) {
  const level = budget(hits, bytes, date);
  if (!level) return level;
  const cause = budget(0, bytes, date) === level ? "storage-estimate" :
    budget(hits, 0, date) === level ? "request-estimate" : "combined-estimate";
  const key = level + ":" + cause;
  if (key !== lastBudgetNotice || date.getTime() - noticeAt >= 60000) {
    console.info("NE3XS policy",key);
    lastBudgetNotice = key;
    noticeAt = date.getTime();
  }
  return level;
}
export function pricing(
  { waiting, slots, minted, burned, volume, awards = 0 },
  pressure = 0,
) {
  const load = waiting / Math.max(3, slots);
  // Smooth thin markets, exclude transfers and escrow. Amounts here in whole EMP.

  const level = Math.max(
    pressure,
    waiting >= 450
      ? 4
      : waiting >= 300 || (waiting >= 40 && load >= 6)
        ? 3
        : waiting >= 100 || (waiting >= 15 && load >= 2)
          ? 2
          : (waiting >= 5 && load >= 1) || volume >= 80
            ? 1
            : 0,
  );
  // Fee responds to load. Cap price when very few questions generate rewards.
  // Price never toggles in response to the last price's burn.
  const capacity =
    volume >= 80 ? Math.max(1, Math.floor((30 * awards) / volume)) : 10;
  const fee = Math.min(capacity, [volume >= 20 ? 1 : 0, 1, 3, 5, 10][level]);
  const target = volume >= 20 ? Math.max(0.8 * fee * volume, burned) : burned;
  const boost = [1, 1, 1.5, 2, 3][level];
  const factor =
    awards < 4
      ? boost
      : Math.max(
          0.05,
          Math.min(
            3,
            ((target + 10 * boost) / (10.5 * (awards + 1))) *
              Math.pow((target + 100) / (minted + 100), 0.55),
          ),
        );
  return { fee, factor };
}
// Demand is a bounded premium on eligible work. Never pay for presence.
export function scarcity({
  waiting,
  slots,
  minted = 0,
  burned = 0,
  awards = 0,
}) {
  // Fade the extra premium once daily issuance outpaces utility consumption.
  // Starter grants and user transfers are deliberately outside this signal.
  const room =
    awards < 4
      ? 1
      : Math.max(
          0,
          Math.min(
            1,
            1 - (20 * Math.max(0, minted - burned)) / Math.max(1, burned),
          ),
        );

  return waiting >= 3 && waiting > slots
    ? Math.round((room * 20 * (waiting - slots)) / waiting)
    : 0;
}
export async function sample(db, now, pressure) {
  const old = await db
    .prepare(
      "select *,coalesce((select v from config where k='premium'),0) premium from market where id=1",
    )
    .first();
  if (old && old.sampled > now - 60) return old;
  const snapshot = await db
    .prepare(
      `select
 (select count(*) from prompts where closed=0 and expires>? and not exists(select 1 from responses where p=prompts.id)) waiting,
 (select coalesce(sum(cap),0) from users where mode='answer' and active=1 and seen>?) slots,
 (select count(*) from prompts where created>?) volume,
 count(*) filter(where kind='mine') awards,
 coalesce(sum((select case when a.at>=p.created+60 then 5 when a.at>=p.created+30 then 2.5 else 1 end from assignments a join prompts p on p.id=a.p where a.p=movements.p and a.u=movements.dst and p.kind='adaptive' and a.at>=p.created+15
 and movements.r=(select id from responses where responses.p=a.p order by rowid limit 1))) filter(where kind='mine'),0) rescued,
 coalesce(sum(amount) filter(where kind in ('mine','shortage')),0)/1e6 minted,
 coalesce(sum(amount) filter(where kind='utility'),0)/1e6 burned
 from movements where kind in ('mine','shortage','utility') and at>?`,
    )
    .bind(now, now - 45, now - 86400, now - 86400)
    .first();
  const { fee, factor: raw } = pricing(snapshot, pressure);
  const premium = scarcity(snapshot);
  const factor = Math.min(
    3,
    normalizeRewards(raw, snapshot.awards, snapshot.rescued) *
      (1 + premium / 100),
  );
  await db.batch([
    db
      .prepare(
        "insert or replace into config select 'premium',? where not exists(select 1 from market where id=1 and sampled>?)",
      )
      .bind(premium, now - 60),
    db
      .prepare(
        "insert into market values(1,?,?,?) on conflict(id) do update set sampled=excluded.sampled,fee=excluded.fee,factor=excluded.factor where market.sampled<=excluded.sampled-60",
      )
      .bind(now, fee, factor),
  ]);
  return db
    .prepare(
      "select *,coalesce((select v from config where k='premium'),0) premium from market where id=1",
    )
    .first();
}
export function meterStatement(db, date) {
  return db
    .prepare(
      "insert into request_meter values(?,1) on conflict(month) do update set hits=hits+1 returning hits",
    )
    .bind(date.toISOString().slice(0, 7));
}
export async function meter(db) {
  const date = new Date();
  const res = await meterStatement(db, date).all();
  return measuredBudget(res.results[0].hits, res.meta?.size_after ?? 0, date);
}

// Reweight the mining pool using observed award counts, independent of tips.
export function normalizeRewards(raw, awards, rescued) {
  return raw / (1 + (0.2 * rescued) / Math.max(1, awards));
}
