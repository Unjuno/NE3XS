import json,sys,collections,pathlib
def metrics(name,i):
 d=json.load(open(name+'/data.json'));trace=d['traces'][i]
 t=next(ts for ts,k in trace if k=='online')
 res={k:next((ts-t for ts,v in trace if v==k and ts>=t),None) for k in ('open','message','visible')}
 es=[(ts-t,k,n) for ts,j,k,n in d['events'] if j==i and 0<=ts-t<d.get("window",75000)]
 res.update(dict(bytes=sum(n for _,k,n in es if k!='db'),trips=sum(k=='db' for _,k,n in es),stmts=sum(n for _,k,n in es if k=='db'),http=sum(k=='http' for _,k,n in es),ws=sum(k=='wsIn' for _,k,n in es),upgrade=sum(k=='upgrade' for _,k,n in es)))
 if any(k=='reply3' for _,k in trace):
  for j in (2,3):
   res['send'+str(j)]=next(ts-t for ts,k in d['traces'][j] if k=='send')
   res['show'+str(j)]=next(ts-t for ts,k in trace if k=='reply'+str(j))
   res['delay'+str(j)]=res['show'+str(j)]-res['send'+str(j)]
 return t,res,es,d
if __name__=='__main__':
 for name in sys.argv[1:]:
  for i,trace in enumerate(json.load(open(name+'/data.json'))['traces']):
   if any(k=='online' for _,k in trace):print(name,i,metrics(name,i)[1])
