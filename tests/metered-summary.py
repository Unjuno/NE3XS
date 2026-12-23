import json
from pathlib import Path
rows=list(map(json.loads,Path("tests/results/metered-stream.jsonl").read_text().splitlines()))
assert len(rows)==360
for s in [4,7,10]:
 for policy in ['prepaid','metered']:
  a=[r for r in rows if r["policy"]==policy and r["slots"]==s]
  def metrics(i):
   n,w,m,r,f,c=map(sum,zip(*(x['stats'][i] for x in a)))
   return [n,round(w/n,3),round(r/n,3),round(100*m/n,2),round(c/n,3),c]
  print(s,policy,'all, more, nonparticipant',*[metrics(i) for i in [0,7,1]])
# Matched routing counterfactual: 5 EMP prepaid, same priority and slots.
for slots in (4,7,10):
 group=[r["stats"][7] for r in rows if r["policy"]=="metered" and r["slots"]==slots]
 n=sum(g[0] for g in group)
 cost=sum(g[5] for g in group)
 print(slots,"identical dispatch, prepaid 5 vs metered",5*n,cost,"saving %",round(100*(1-cost/(5*n)),2))
