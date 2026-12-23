"""Map repeated API measurements to a hypothetical day. No demand elasticity."""
import json,statistics as st
from pathlib import Path
rows=list(map(json.loads,Path("tests/results/headroom.jsonl").read_text().splitlines()))
schedule=[72,72,32,32,32,32,72,112,160,112,112,160,240,160,112,112,160,240,240,320,320,240,160,112]
for auto in (False,True):
 stats={}
 for n in sorted(set(schedule)):
  a=[r for r in rows if r['auto']==auto and r['n']==n]
  assert len(a)>=3
  med=lambda k:st.median(r[k] for r in a)
  p=[max(r['p95'],r['s95'],r['r95']) for r in a]
  print(auto,n,med('count'),med('price'),med('cpu'),med('elapsed'),med('first'),med('answers'),med('assignments'),st.median(p),min(p),max(p),sum(r['errors'] for r in a))
  stats[n]={k:med(k) for k in a[0]}
 def series(k):return [stats[n][k] for n in schedule]
 c=series('cpu')
 print('cpu peak,mean,sd,cv',max(c),st.mean(c),st.pstdev(c),st.pstdev(c)/st.mean(c))
 print('questions,firsts,answers,assignments',*[sum(series(k)) for k in ('count','first','answers','assignments')])
limits=list(map(json.loads,Path("tests/results/limits.jsonl").read_text().splitlines()))
for auto in (False,True):
 for n in sorted({x['n'] for x in limits}):
  trials=[x for x in limits if x['n']==n and x['auto']==auto]
  p=[max(x['p95'],x['s95'],x['r95']) for x in trials]
  print('limits',auto,n,'first ms',st.median(x['firstMs'] for x in trials),'p95 median/min/max',st.median(p),min(p),max(p),'errors',sum(x['errors'] for x in trials))
daily=list(map(json.loads,Path("tests/results/volume-day.jsonl").read_text().splitlines()))
for auto in (False,True):
 r=[x for n in schedule for x in daily if x['n']==n and x['auto']==auto]
 total=sum(x['questions'] for x in r)
 print('volume',auto,total/5,sum(x['wait']*x['questions'] for x in r)/total,sum(x['missing'] for x in r)/total,sum(x['answers'] for x in r)/total)
 for n in sorted(set(schedule)):
  g=[x for x in r if x['n']==n]
  print(n,st.mean(x['wait'] for x in g),st.mean(x['answers']/x['questions'] for x in g))
