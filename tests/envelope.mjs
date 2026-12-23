// 31-day steady month, full end-of-year DB charged conservatively.
// Re-run capacity.mjs to update the increment, 500 DAU, 1 prompt/day.
import { budget } from "../nexus/economy.mjs";
const growth = Number(process.env.GROWTH || 101138432);
for (const [normal, share, fallback] of [
  [6, 0, 0],
  [10, 0, 0],
  [10, 0.05, 75],
  [10, 0.1, 75],
  [10, 0.2, 75],
  [10, 0.1, 300],
  [10, 1, 300],
  [13, 0.1, 75],
  [15, 0.1, 75],
  [10, 1, 375],
]) {
  let allowed = 0,
    open = 0,
    base = 0;
  for (let dau = 1; dau <= 3000; dau++) {
    const size = 11638976 + (growth * dau) / 500;
    const hits = Math.ceil(31 * dau * (normal + share * fallback));
    const cost = 50 + hits * 0.00015 + (size * 150) / 2 ** 30;
    const stage = budget(hits, size, new Date("2027-03-31T12:00:00Z"));
    if (cost <= 125) allowed = dau;
    if (stage < 3) open = dau;
    if (stage === 0) base = dau;
    if (dau === 500)
      console.log("500 DAU", normal, share, fallback, cost.toFixed(2), stage);
  }
  console.log({ normal, share, fallback, base, open, allowed });
}
