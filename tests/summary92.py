import csv,json,collections,statistics as st,sys,re
from pathlib import Path
v96='--v96' in sys.argv
v95='--v95' in sys.argv
v94='--v94' in sys.argv
out=Path('../bench96' if v96 else '../bench95' if v95 else '../bench94' if v94 else '../bench92')
def save(name,data):
 with open(out/name,'w') as f:
  w=csv.DictWriter(f,fieldnames=data[0],lineterminator='\n');w.writeheader();w.writerows(data)
v93=v96 or v95 or v94 or '--v93' in sys.argv
rows=[];details=[]
for i in range(1,int(sys.argv[1])+1):
 for v in (['base','new'] if v93 else ['fast','new']):
  j=json.loads((out/f'{v}{i}.json').read_text());a,b=j['times'];s=j['stats']
  assert j['counts']==[2,1] and a and b
  rr=[r for r in s['rows'] if r['stage']=='queue']
  total=lambda k:sum(r.get(k,0) for r in rr)
  sql=[r for r in rr if 'q' in r]
  assert all(isinstance(r['read'],int) and isinstance(r['write'],int) for r in sql)
  assert {'ws/sync','ws/reply','ws/prompt'}<={r['path'] for r in sql}
  g=collections.defaultdict(lambda:[0]*3)
  for r in sql:
   q=r['q'];k=r['path']
   if k.endswith('sync') or k.endswith('sync/events'):
    k=next((label for part,label in [('with demand as materialized','market'),('select count(*) n','market'),('select a.*','auth'),('insert into limits','quota'),('select prompts.rowid _pos','snapshot'),('select rowid _pos','snapshot'),('select r.rowid','snapshot'),('select (select json_group_array','snapshot'),('select coalesce((select sum','snapshot'),('select kind,at','snapshot')] if q.startswith(part)),'routing-pulse')
   for p,x in enumerate([1,r['read'],r['write']]):g[k][p]+=x
  ver='v91' if v=='fast' else 'v92'
  if v96:ver='v95' if v=='base' else 'v96'
  elif v95:ver='v94' if v=='base' else 'v95'
  elif v94:ver='v93' if v=='base' else 'v94'
  elif v93:ver='v92' if v=='base' else 'v93'
  for k,(n,r,w) in g.items():details.append(dict(run=i,version=ver,group=k,sql=n,read=r,write=w))
  recovery=re.findall('reopened ([0-9.]+)',(out/f'{v}{i}.log').read_text())
  assert s['connections']==(4 if i<=10 else 5) and bool(recovery)==(10<i<14)
  rows.append(dict(run=i,version=ver,cut=2 if i==14 else int(i>10),first=a,second=b,A=2,B=1,missing=0,connections=s['connections'],reopen=float(recovery[0]) if recovery else None,bytes=total('up')+total('down'),wsBytes=sum(r.get('up',0)+r.get('down',0) for r in rr if r.get('frame')),reads=total('read'),writes=total('write'),sql=len(sql),market=g['market'][0],snapshot=g['snapshot'][1],sync=sum(r['path']=='ws/sync' and 'up'in r for r in rr)))
save('trials.csv',rows);save('groups.csv',details)
for cut in [0,1,2]:
 for v in (['v95','v96'] if v96 else ['v94','v95'] if v95 else ['v93','v94'] if v94 else ['v92','v93'] if v93 else ['v91','v92']):
  ss=[r for r in rows if r['cut']==cut and r['version']==v]
  if ss:print(cut,v,{k:round(st.median(r[k] for r in ss),4) for k in ss[0] if k not in ['run','version','cut'] and ss[0][k]!=None})
