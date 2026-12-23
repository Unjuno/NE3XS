"""Run node tests/wait-pressure.mjs 5 > tests/results/wait-pressure.jsonl first."""
import json
from pathlib import Path
from statistics import mean

rows = [json.loads(line) for line in Path(__file__).with_name("results").joinpath("wait-pressure.jsonl").read_text().splitlines()]
print("slots,participants,policy,runs,helper_s,other_s,all_s,other_unanswered_pct,firsts,replies")
for slots in (3, 8, 12):
    for n in (6, 12, 18, None):
        for policy in (15, "auto"):
            sample = [r for r in rows if r["width"] == slots and (n is None or r["n"] == n)
                      and r["waitCreditSeconds"] == policy]
            assert len(sample) == (5 if n else 15)
            h, o = ([v for r in sample for v in r[k]["waits"]] for k in ("helpers", "others"))
            times = [round(mean(70 if t is None else t for t in group), 2) for group in (h, o, h + o)]
            print(slots, n or "all", policy, len(sample), *times, round(100*o.count(None)/len(o), 2),
                  round(24-(h+o).count(None)/len(sample), 2),
                  round(mean(r["helpers"]["replies"]+r["others"]["replies"] for r in sample), 2), sep=",")
