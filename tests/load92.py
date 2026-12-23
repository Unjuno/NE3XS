"""Loopback-only WSS concurrency probes with separate sessions and a fresh D1 per cohort."""
import os,asyncio,websockets,subprocess,ssl,json,time,statistics,math,sys
ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
ctx.check_hostname=False
ctx.verify_mode=ssl.CERT_NONE
async def test(version,n):
 proc=subprocess.Popen(['node','tests/run92.mjs',version],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
 clients=[]
 def rpc(k):
  print(k,file=proc.stdin,flush=True)
  return json.loads(proc.stdout.readline())
 try:
  port=int(proc.stdout.readline())
  tokens=rpc('seed '+str(n))
  url=f'localhost:{port}'
  async def connect(t):
   ws=await websockets.connect('wss://'+url+'/api/live?q=1',origin='https://'+url,additional_headers={'Cookie':'__Host-ne3xs='+t},ssl=ctx,proxy=None,open_timeout=15,ping_interval=None)
   clients.append(ws)
  for off in range(0,n,16):await asyncio.gather(*map(connect,tokens[off:off+16]))
  assert len(clients)==n
  rpc('cost')
  rev=[0]*n
  async def call(i,k):
   begin=time.monotonic()
   try:
    w=clients[i];await w.send(json.dumps([k,0,rev[i]]))
    async with asyncio.timeout(6.5):
     while True:
      m=json.loads(await w.recv())
      if m[0]!=k:continue
      if m[1]!=200:return False
      if isinstance(m[2],dict):rev[i]=m[2].get('v',rev[i])
      return 1000*(time.monotonic()-begin)
   except (TimeoutError,websockets.ConnectionClosed):return False
  for phase,rounds in [('cold',1),('warm',10)]:
   ms=[]
   for k in range(rounds):ms+=await asyncio.gather(*(call(i,k+(1 if phase=='cold' else 2)) for i in range(n)))
   ok=sorted(t for t in ms if t is not False)
   print(json.dumps(dict(version=version,n=n,phase=phase,total=len(ms),ok=len(ok),median=round(statistics.median(ok),2) if ok else None,p95=round(ok[math.ceil(.95*len(ok))-1],2) if ok else None,maximum=round(max(ok),2) if ok else None,**rpc('cost'))),flush=True)
 finally:
  await asyncio.gather(*(w.close() for w in clients),return_exceptions=True)
  proc.stdin.close();proc.wait(timeout=10)
for n in map(int,os.getenv("SIZES","4,10,30,100,300").split(",")):
 for v in (sys.argv[1:] or ['fast','new']):asyncio.run(test(v,n))
