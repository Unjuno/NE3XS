// Synthetic (default 250 DAU); no production messages or user records. JST, 5s ticks.
// All questions adaptive, 24h TTL. Fixed daily user cohort, random visits.
// Each visitor asks once and optionally spends the last 8 of 10 min answering.
// Candidate ranking approximated by spare capacity + random ties. No blocks,
// priorities or follow-up affinity. One active writer per person, cap 3.
import assert from "node:assert/strict";
import { pricing, normalizeRewards, scarcity } from "../nexus/economy.mjs";
import { reward } from "../nexus/api.mjs";
const weights = [
  3, 2, 1, 0.6, 0.5, 1, 2, 4, 5, 4, 4, 4, 7, 5, 4, 4, 4, 5, 6, 7, 8, 9, 8, 5,
];
const T = 17280,
  H = 720,
  days = +process.env.DAYS || 60;
function rnd(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const sum = weights.reduce((a, b) => a + b);
function sim(
  share,
  adjust,
  seed,
  accept = 0.6,
  seconds = 60,
  unanswerable = 0,
) {
  const rng = rnd(seed),
    N = +process.env.DAU || 250;
  const users = Array.from({ length: N }, (_, i) => ({
    i,
    lang: i % 10 ? 0 : 1,
    end: 0,
    tasks: [],
    job: null,
  }));
  const arrivals = new Map(),
    starts = new Map(),
    qs = [],
    live = new Set();
  function add(map, t, v) {
    if (!map.has(t)) map.set(t, []);
    map.get(t).push(v);
  }
  for (let d = 0; d < days + 2; d++) {
    const order = users.map((u) => [rng(), u]).sort((a, b) => a[0] - b[0]);
    for (const [j, [, u]] of order.entries()) {
      let x = rng() * sum,
        h = 0;
      while (x >= weights[h]) x -= weights[h++];
      const t = d * T + h * H + Math.floor(rng() * H);
      const q = {
        id: qs.length,
        t,
        h,
        u,
        seen: new Set(),
        held: 0,
        when: new Map(),
        hard: rng() < 0.08,
        done: 0,
      };
      qs.push(q);
      add(arrivals, t, q);
      if (j < Math.round(share * N)) add(starts, t + 24, u);
    }
  }
  const daily = Array.from({ length: days }, () => []);
  const stats = Array.from({ length: 24 }, () => ({
    n: 0,
    zero: 0,
    wait: [],
    rare: [],
    main: [],
  }));
  let backlog = [],
    wasted = 0,
    offers = 0,
    first = 0,
    late = 0;
  const valid = (q) => q.t >= T && q.t < (days + 1) * T;
  function assign(q, t, firstPass = false, queued = false) {
    const cap =
      firstPass || queued ? 1 : t - q.t < 3 ? 3 : t - q.t < 9 ? 6 : 10;
    if (q.held >= cap) return;
    const people = [];
    for (const u of live)
      if (
        u !== q.u &&
        u.lang === q.u.lang &&
        !q.seen.has(u) &&
        u.tasks.length < 3
      )
        people.push([u, rng() - 0.33 * u.tasks.length]);
    people.sort((a, b) => b[1] - a[1]);
    for (const [u] of people) {
      if (q.held >= cap) break;
      q.seen.add(u);
      q.when.set(u, t);
      q.held++;
      u.tasks.push(q);
      if (valid(q)) offers++;
    }
  }
  for (let t = 0; t < (days + 2) * T; t++) {
    for (const u of live) {
      if (u.end <= t) {
        live.delete(u);
        u.job = null;
        continue;
      }
      if (u.job?.finish <= t) {
        const { q, skip, at } = u.job;
        u.job = null;
        u.tasks = u.tasks.filter((a) => a !== q);
        if (skip) q.held--;
        else if (t < q.t + T) {
          if (!q.done) {
            q.done = t;
            if (valid(q)) {
              first++;
              if (q.when.get(u) - q.t >= 24) late++;
            }
          } else if (valid(q)) wasted++;
        }
      }
    }
    for (const u of starts.get(t) || []) {
      u.end = t + 12 * (+process.env.MINUTES || 8);
      live.add(u);
    }
    if (t >= T && t < (days + 1) * T) {
      const s = stats[Math.floor(t / H) % 24];
      s.n += live.size;
      s.zero += +(live.size === 0);
    }
    for (const u of live)
      u.tasks = u.tasks.filter((q) => t < q.t + T && (!adjust || !q.done));
    for (const q of arrivals.get(t) || []) {
      backlog.push(q);
      assign(q, t, true);
    }
    if (!live.size) continue;
    backlog = backlog.filter((q) => !q.done && t < q.t + T);
    const rank = (q) =>
      !adjust
        ? 0
        : t - q.t >= 360
          ? -3
          : t - q.t >= 84 && t - q.t < 108
            ? -2
            : t - q.t < 24
              ? -1
              : 0;
    const pool = backlog
      .filter(
        (q) =>
          q.held < 10 &&
          [...live].some(
            (u) =>
              u !== q.u &&
              u.lang === q.u.lang &&
              u.tasks.length < 3 &&
              !q.seen.has(u),
          ),
      )
      .sort((a, b) => !!a.held - !!b.held || rank(a) - rank(b) || a.t - b.t)
      .slice(0, 12);
    for (const q of pool)
      assign(
        q,
        t,
        false,
        pool.some(
          (other) => q !== other && q.u.lang === other.u.lang && !other.held,
        ),
      );
    for (const u of live) {
      if (u.job || !u.tasks.length) continue;
      const q = u.tasks
        .slice()
        .sort((a, b) => rank(a) - rank(b) || a.t - b.t)[0];
      const rand = rnd(
        (seed ^
          Math.imul(q.id + 1, 2654435761) ^
          Math.imul(u.i + 1, 1597334677)) >>>
          0,
      );
      const skip =
        (unanswerable > 0 && q.id % 20 === 0) ||
        rand() > (q.hard ? 0.12 : accept);
      const duration = skip
        ? 2
        : Math.max(
            3,
            Math.round(
              (seconds / 5) *
                Math.exp(
                  0.55 *
                    Math.sqrt(-2 * Math.log(1 - rand())) *
                    Math.cos(2 * Math.PI * rand()),
                ),
            ),
          );
      u.job = { q, skip, finish: t + duration, at: t };
    }
  }
  for (const q of qs.filter(valid)) {
    const s = stats[q.h],
      delay = q.done ? (q.done - q.t) * 5 + 3 : Infinity;
    daily[Math.floor(q.t / T) - 1].push(delay);
    s.wait.push(delay);
    s[q.u.lang ? "rare" : "main"].push(delay);
  }
  function metric(list) {
    const done = list.filter(isFinite).sort((a, b) => a - b);
    const percent = (x) => +((100 * x) / list.length).toFixed(2);
    return {
      N: list.length,
      median: done[Math.floor(done.length * 0.5)],
      p90: done[Math.floor(done.length * 0.9)],
      within30: percent(list.filter((x) => x <= 30).length),
      within60: percent(list.filter((x) => x <= 60).length),
      within120: percent(list.filter((x) => x <= 120).length),
      no600: percent(list.filter((x) => x > 600).length),
      no24h: percent(list.length - done.length),
    };
  }
  const hourly = stats.map((s, h) => ({
    h,
    online: +(s.n / (days * H)).toFixed(2),
    none: +((s.zero / (days * H)) * 100).toFixed(1),
    ...metric(s.wait),
  }));
  const total = metric(stats.flatMap((s) => s.wait));
  assert.equal(total.N, days * N);
  const byDay = daily.map(metric);
  const range = (k) =>
    [0.1, 0.9].map(
      (frac) =>
        byDay.map((d) => d[k]).sort((a, b) => a - b)[Math.floor(days * frac)],
    );
  // Illustrative steady demand: 30% qualifying ratings before 10min, 5% later.
  // Same reference length and score for all. No starter grants or spending response.
  let minted = 0,
    burned = 0;
  const awards = Math.round(
    (0.3 * total.N * (1 - total.no600 / 100) +
      0.05 * (first - total.N * (1 - total.no600 / 100))) /
      days,
  );
  const rescued = Math.round((awards * late) / Math.max(1, first));
  for (let day = 0; day < 365; day++) {
    const { factor, fee } = pricing({
      volume: N,
      slots: 3,
      waiting: 3,
      awards,
      minted,
      burned,
    });
    const d = adjust
      ? Math.min(
          3,
          normalizeRewards(factor, awards, rescued) *
            (1 + scarcity({ waiting: 3, slots: 3 }) / 100),
        )
      : factor;
    const ordinary = reward(120, 5, d),
      extra = reward(120, 5, adjust ? Math.min(3, 1.2 * d) : d);
    minted = (ordinary * (awards - rescued) + extra * rescued) / 1e6;
    burned = N * fee;
  }
  return {
    share,
    adjust,
    accept,
    seconds,
    unanswerable,
    seed,
    days,
    total,
    offers,
    wasted,
    first,
    late,
    awards,
    rescued,
    minted,
    burned,
    medianRange: range("median"),
    missRange: range("no600"),
    main: metric(stats.flatMap((s) => s.main)),
    rare: metric(stats.flatMap((s) => s.rare)),
    hourly,
  };
}
for (const [share, a, s, hard] of process.env.PROFILE
  ? [[+process.env.PROFILE, 0.6, 60, 0]]
  : [
      [0.5, 0.6, 60, 0],
      [0.3, 0.6, 60, 0],
      [0.7, 0.6, 60, 0],
      [0.5, 0.4, 90, 0],
      [0.5, 0.6, 60, 0.05],
    ])
  for (const adjust of [false, true]) {
    const result = sim(
      share,
      adjust,
      +(process.env.SEED || 20261220),
      a,
      s,
      hard,
    );
    console.log(JSON.stringify(result));
  }
