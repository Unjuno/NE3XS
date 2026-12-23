// Paired, seeded, synthetic visits. No stored conversations. Genuinely unanswered
// after 120s is distinct from lifetime expiry. No assumed reward response by default.
import { forecast, width, bonus, affinity } from "../nexus/api.mjs";
function run(N, share, seed, next, incentive = 0) {
  const rand = (i, j, k) => {
    let a =
      Math.imul(seed + 1, 2654435761) ^
      Math.imul(i + 1, 374761393) ^
      Math.imul(j + 1, 668265263) ^
      Math.imul(k + 1, 1597334677);
    a = Math.imul(a ^ (a >>> 16), 2246822507);
    a = Math.imul(a ^ (a >>> 13), 3266489909);
    return ((a ^ (a >>> 16)) >>> 0) / 4294967296;
  };
  const users = Array.from({ length: Math.round(N * share) }, (_, i) => {
    const skill = i % 5,
      accept = 0.12 + 0.52 * rand(i, 10, 2),
      duration = 7 + Math.round(33 * rand(i, 11, 3));
    const hist = Array.from({ length: 10 }, (_, j) => {
      const topic = Math.floor(rand(i, j, 81) * 5),
        ok = rand(i, j, 82) < accept + (topic === skill ? 0.28 : 0);
      return [
        String(topic),
        "ja",
        1,
        0,
        ok ? (topic === skill ? 5 : 3) : 0,
        1,
        ok ? duration : null,
        90,
      ];
    });
    return {
      i,
      skill,
      accept,
      duration,
      until: 0,
      held: 0,
      stats: Array.from({ length: 5 }, (_, j) => {
        const tag = String(j);
        return {
          ...forecast(hist, tag, 1),
          base: affinity(hist, tag, "ja", 1),
        };
      }),
    };
  });
  const qs = Array.from({ length: Math.round(0.2 * N) }, (_, id) => ({
    id,
    topic: Math.floor(rand(id, 1, 40) * 5),
    t: Math.floor(rand(id, 1, 41) * 60),
    seen: [],
    done: Infinity,
    typing: 0,
    hold: 0,
  }));
  let offers = 0;
  for (let t = 0; t < 180; t++) {
    const open = qs.filter((q) => q.t <= t && t < q.t + 120 && t <= q.done);
    for (const q of open)
      if (q.done === t || q.t + 119 === t) for (const u of q.seen) u.held--;
    const pending = open
      .filter((q) => q.done > t && q.t + 119 > t)
      .sort(
        (a, b) => Number(!b.seen.length) - Number(!a.seen.length) || a.t - b.t,
      );
    for (const q of pending) {
      const age = t - q.t;
      if (age && t % 5) continue;
      if (next && q.typing <= t && q.hold > t) continue;
      let cap = age < 15 ? 3 : age < 45 ? 6 : 10;
      if (next && age >= 60 && !pending.some((x) => !x.seen.length)) cap = 12;
      if (q.seen.length >= cap) continue;
      const eligible = users.filter((u) => u.held < 3 && !q.seen.includes(u));
      const candidates = eligible
        .map((u) => {
          const f = u.stats[q.topic],
            prob = f.prob * (1 - (0.6 * u.held) / 3);
          return {
            u,
            prob,
            rank:
              f.base +
              0.1 * rand(q.id, u.i, 2) -
              u.held * 0.04 +
              (next ? 0.62 * (prob - 0.5) + 0.24 * f.skill : 0),
          };
        })
        .sort((a, b) => b.rank - a.rank);
      if (!candidates.length) continue;
      if (cap === 12 && candidates.length < 44) cap = 10;
      if (q.seen.length >= cap) continue;
      if (!age)
        cap = next
          ? width(
              candidates.length,
              candidates[0].prob,
              pending.some((x) => x !== q && !x.seen.length),
            )
          : 1;
      for (const { u } of candidates.slice(0, cap - q.seen.length)) {
        offers++;
        q.seen.push(u);
        u.held++;
        const extra = next ? incentive * (bonus(age) - 1) : 0;
        if (
          u.until > t ||
          rand(q.id, u.i, 22) >
            u.accept + (q.topic === u.skill ? 0.28 : 0) + extra
        )
          continue;
        const start = t + 1 + Math.floor(5 * rand(q.id, u.i, 23)),
          end = start + u.duration;
        u.until = end;
        if (!q.hold) {
          q.typing = start;
          q.hold = Math.min(end, start + 7);
        }
        q.done = Math.min(q.done, end);
      }
    }
  }
  return [
    qs.filter((q) => q.done - q.t < 120).map((q) => q.done - q.t),
    qs.length,
    offers,
  ];
}
for (const n of [100, 300, 500])
  for (const p of [0.1, 0.3, 0.6])
    for (const [next, extra] of [
      [false, 0],
      [true, 0],
      [true, 0.1],
    ]) {
      let total = 0,
        offers = 0,
        times = [];
      for (let seed = 0; seed < 100; seed++) {
        const [v, k, m] = run(n, p, seed, next, extra);
        times.push(...v);
        total += k;
        offers += m;
      }
      const mean = times.reduce((a, b) => a + b, 0) / times.length;
      console.log(
        n,
        p,
        next ? (extra ? "bonus" : "new") : "old",
        total,
        ...[
          mean,
          100 * (1 - times.length / total),
          offers / total,
          (mean * times.length + 120 * (total - times.length)) / total,
        ].map((x) => x.toFixed(2)),
      );
    }
