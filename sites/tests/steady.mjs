// Replay one 31-day month including overhead under different fallback durations.
// Requests only. No assumption that provider WebSocket frames are free is verified here.
import {
  budget,
  pricing,
  scarcity,
  normalizeRewards,
} from "../nexus/economy.mjs";
import { reward } from "../nexus/api.mjs";
import assert from "node:assert/strict";
const size = Number(process.env.BYTES || 118008000);
for (const [daily, fail, extra] of [
  [6, 0, 75],
  [6, 0.1, 75],
  [6, 0.2, 75],
  [6, 0.1, 300],
  [10, 0.1, 75],
  [10, 0.2, 75],
  [10, 0.1, 300],
  [6, 1, 220],
]) {
  let hits = 0,
    peak = 0;
  for (let day = 1; day <= 31; day++) {
    hits += Math.round(500 * (daily + fail * extra));
    peak = Math.max(peak, budget(hits, size, new Date(Date.UTC(2027, 2, day))));
  }
  console.log({
    daily,
    fail,
    extra,
    hits,
    peak,
    credits: +(50 + hits * 0.00015 + (size * 150) / 2 ** 30).toFixed(2),
  });
}
// Eligible mining only, constant 120-token five-star work. Supply changes at 8h.
for (const hours of [0, 8, 24]) {
  let minted = 0,
    burned = 0,
    out = 0,
    used = 0;
  const history = [];
  for (let t = 0; t < 365 * 24; t++) {
    const shortage = t % 24 < hours;
    const state = {
      waiting: shortage ? 6 : 1,
      slots: shortage ? 2 : 4,
      volume: 500,
      awards: 100,
      minted,
      burned,
    };
    const { factor, fee } = pricing(state);
    const bonus = scarcity(state);
    const d = Math.min(
      3,
      normalizeRewards(factor, 100, 40) * (1 + bonus / 100),
    );
    const pay = reward(120, 5, d),
      rescue = reward(120, 5, Math.min(3, d * 1.2));
    assert(pay >= 0 && rescue <= 50000000 && fee === 1);
    const issued = (60 * pay + 40 * rescue) / 24e6,
      spent = (500 * fee) / 24;
    const [m, b] = history[t % 24] || [0, 0];
    minted += issued - m;
    burned += spent - b;
    out += issued;
    used += spent;
    history[t % 24] = [issued, spent];
  }
  console.log({
    hours,
    issued: Math.round(out),
    spent: Math.round(used),
    netPercent: +(100 * (out / used - 1)).toFixed(2),
  });
}
// Ten minutes foreground. Assume 300 requests in a full HTTP-only session
// without pacing; 7s / 15s pressure delays for disconnected clients.
for (const fail of [0, 0.05, 0.1, 0.2, 1]) {
  let requests = 0,
    peak = 0;
  const levels = [0, 0, 0, 0];
  for (let d = 1; d <= 31; d++) {
    for (let i = 0; i < 500; i++) {
      const level = budget(requests, size, new Date(Date.UTC(2027, 2, d)));
      levels[level]++;
      peak = Math.max(peak, level);
      requests += 6 + (i % 100 < fail * 100 ? [300, 86, 40, 40][level] : 0);
    }
  }
  console.log(
    "paced",
    fail,
    requests,
    peak,
    levels,
    (50 + requests * 0.00015 + (size * 150) / 2 ** 30).toFixed(2),
  );
}
assert.equal(
  scarcity({ waiting: 6, slots: 1, awards: 90, minted: 530, burned: 500 }),
  0,
);
