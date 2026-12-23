"""Aggregate per-wave stats from load93.py stderr (omit diagnostic logs)."""
import sys,json,math,statistics,csv
writer=csv.writer(sys.stdout,lineterminator='\n')
writer.writerow(['test','version','cohort','step','success','median_ms','p95_ms','p99_ms','max_ms','sql','reads','writes'])
for name in sys.argv[1:]:
 cohort=0
 for line in open(name):
  if not line.startswith('{"version"'):continue
  r=json.loads(line)
  if r['phase']=='cold':cohort+=1
  times=r['ms']
  def p(x):return times[math.ceil(len(times)*x)-1] if times else ''
  writer.writerow([name.split('/')[-1],r['version'],cohort,r['phase']+str(r['k']),len(times),round(statistics.median(times),2) if times else '',p(.95),p(.99),p(1),r['sql'],r['reads'],r['writes']])
