from pathlib import Path
import json
for case in ['steady','burst']:
 rows=list(map(json.loads,Path(f'tests/results/{case}-emp.jsonl').read_text().splitlines()))
 assert len(rows)==360
 for slots in (4,7,10):
  for unified in (False,True):
   group=[r for r in rows if r['slots']==slots and r['unified']==unified]
   def metrics(g,i):
    n,wait,miss,ans,fast=map(sum,zip(*(r['stats'][i] for r in g)))
    return [round(a/n,2) for a in (wait,100*miss,ans,100*fast)]
   print(case,slots,unified,'all/others/participants/0/2/5',*[metrics(group,i) for i in range(6)])
   if slots==4: print('miss by rate',*[metrics([r for r in group if r['rate']==rate],1)[1] for rate in (.25,.5,.75)])
