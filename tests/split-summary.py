import json
from pathlib import Path
rows=list(map(json.loads,Path("tests/results/split-stream.jsonl").read_text().splitlines()))
assert len(rows)==540
for s in [4,7,10]:
 for policy in ['current','split','choice']:
  a=[r for r in rows if r["policy"]==policy and r["slots"]==s]
  def metrics(g,i):
   n,w,m,r,f=map(sum,zip(*(x['stats'][i] for x in g)))
   return [round(v/n,2) for v in [w,m*100,r,f*100]]
  print(s,policy,'all,others,speed,more',*[metrics(a,i) for i in [0,1,6,7]])
  if s==4:print([metrics([x for x in a if x['rate']==k],1)[1] for k in [.25,.5,.75]])
