// Injected verbatim in the QA-only pair wrapper. No timers, socket IDs,
// response data or sample history. Percentiles are nearest-rank in ms.
// The last bucket means at least 6500 ms (the client's WS timer boundary).
export function pairTiming() {
  const limit = 6500;
  const counters = new Map();
  return {
    add(kind, ms) {
      if (!Number.isSafeInteger(ms) || ms < 0) throw Error("invalid frame timing");
      let bucket = counters.get(kind);
      if (!bucket) {
        bucket = { n: 0, max: 0, bins: new Float64Array(limit + 1) };
        counters.set(kind, bucket);
      }
      bucket.n++;
      bucket.max = Math.max(bucket.max, ms);
      bucket.bins[Math.min(ms, limit)]++;
    },
    snapshot() {
      const out = {};
      for (const [kind, { n, max, bins }] of counters) {
        const ranks = [Math.ceil(n / 2), Math.ceil(n * 0.95), Math.ceil(n * 0.99)];
        const values = [];
        for (let i = 0, sum = 0; i <= limit && values.length < ranks.length; i++) {
          sum += bins[i];
          while (sum >= ranks[values.length]) values.push(i);
        }
        const [p50, p95, p99] = values;
        out[kind] = { n, p50, p95, p99, max, atLeast6500: bins[limit] };
      }
      return out;
    },
  };
}
