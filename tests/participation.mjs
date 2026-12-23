// Sensitivity model, not a forecast. Three offers are available. No assumed
// increase in willingness. Reuse each participant's choices, interruptions
// and writing times across both interfaces. One avoided tap per reply.
import assert from "node:assert/strict";
for (const users of [100, 300, 500])
  for (const willing of [0.1, 0.3, 0.6]) {
    const result = [0, 1.5].map((tap) => {
      let seed = users * 153;
      const random = () =>
        (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
      let answered = [0, 0, 0],
        started = 0;
      for (let trial = 0; trial < 1000; trial++)
        for (let i = 0; i < users; i++) {
          const window = 15 + random() * 105;
          if (random() > willing) continue;
          started++;
          let seconds = 0;
          for (let j = 0; j < 3; j++) {
            if (j && random() > 0.7) break;
            seconds += 7 + random() * 30 + tap;
            if (seconds <= window) answered[j]++;
          }
        }
      return {
        tap,
        started,
        answered,
        percent: answered.map((n) => +((100 * n) / (1000 * users)).toFixed(2)),
      };
    });
    assert.equal(result[0].started, result[1].started);
    console.log(JSON.stringify({ users, willing, result }));
  }
