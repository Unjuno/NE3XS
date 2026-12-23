"""Run node tests/wait-lottery.mjs 5 > tests/results/wait-lottery.jsonl first."""
import json
from pathlib import Path
from statistics import mean
from sys import argv
rows = list(map(json.loads, Path(argv[1] if len(argv)>1 else "tests/results/wait-lottery.jsonl").read_text().splitlines()))
print("slots,n,policy,first_s,participant_s,other_s,other_unanswered_pct,answers,paid_s,free_s,first_count")
for width in (3,8,12):
    for n in (6,12,18,None):
        for policy in (15,"auto","weighted"):
            a=[r for r in rows if r['width']==width and (not n or r['n']==n) and r['waitCreditSeconds']==policy]
            if len(argv)==1: assert len(a)==(5 if n else 15)
            if not a: continue
            h,o,p,f=([v for r in a for v in r[k]['waits']] for k in ('helpers','others','paid','free'))
            assert h.count(None)+o.count(None)==p.count(None)+f.count(None)
            def t(g):return round(mean(v or 70 for v in g),2)
            print(width,n or "all",policy,t(h+o),t(h),t(o),round(100*o.count(None)/len(o),2),
                  round(mean(r['helpers']['replies']+r['others']['replies'] for r in a),2),
                  t(p),t(f),round(24-(h+o).count(None)/len(a),2),sep=",")
