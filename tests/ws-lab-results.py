"""Validate complete D1 metadata and report only the common post-online window."""
import sys,json,csv,pathlib
def calculate(path):
 d=json.loads(pathlib.Path(path,'data.json').read_text())
 assert not d['errors'] and len(d['traces'])==4
 trace=d['traces'][0]
 t=next(ts for ts,k in trace if k=='online')
 def first(k):return next(ts-t for ts,name in trace if ts>=t and name==k)
 events=[(ts-t,i,k,n,*a) for ts,i,k,n,*a in d['events'] if t<=ts<t+d['window']]
 def event(k):return next(row[0] for row in events if row[1:3]==(0,k))
 def dbstats(rows):
  db=[x for x in rows if x[2]=='db']
  sql=sum(x[3] for x in db)
  meta=[m for x in db for m in x[4]]
  assert len(meta)==sql and all(isinstance(v,int) and v>=0 for m in meta for v in m), 'Incomplete D1 counters'
  return [sum(x[3] for x in rows if x[2] in ('upgrade','http','wsIn','wsOut')),len(db),sql,sum(m[0] for m in meta),sum(m[1] for m in meta)]
 own=[x for x in events if x[1]==0]
 handshake=[x for x in own if x[2]=='db' and x[6]=='upgrade']
 assert len([x for x in own if x[2]=='upgrade'])==1
 return [d['window'],first('construct'),event('arrival'),event('worker'),event('upgrade'),first('open'),first('message'),first('reply1'),first('reply2'),first('reply3'),len(handshake),sum(t+x[0]-x[5] for x in handshake),*dbstats(handshake)[2:],*dbstats(own),*dbstats(events)]
if __name__=='__main__':
 w=csv.writer(sys.stdout)
 w.writerow(['run','window_ms','create_ms','arrival_ms','worker_ms','101_ms','open_ms','ws_sync_ms','reply1_ms','reply2_ms','reply3_ms','upgrade_calls','upgrade_db_duration_ms','upgrade_sql','upgrade_read','upgrade_written']+[p+k for p in ('asker_','all_') for k in ('bytes','calls','sql','read','written')])
 for path in sys.argv[1:]:w.writerow([pathlib.Path(path).name,*calculate(path)])
