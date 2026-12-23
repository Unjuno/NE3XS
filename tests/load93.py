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
  plan=json.loads(subprocess.check_output(['node','tests/cadence93.mjs',version,str(n),'60'])) if os.getenv("REPLAY") else None
  port=int(proc.stdout.readline())
  tokens=rpc('seed '+str(n))
  url=f'localhost:{port}'
  async def connect(t):
   ws=await websockets.connect('wss://'+url+'/api/live?q=1',origin='https://'+url,additional_headers={'Cookie':'__Host-ne3xs='+t},ssl=ctx,proxy=None,open_timeout=15,ping_interval=None)
   return ws
  for off in range(0,n,16):clients.extend(await asyncio.gather(*map(connect,tokens[off:off+16])))
  assert len(clients)==n
  rpc('cost')
  rev=[0]*n
  counts=[]
  async def call(i,k):
   begin=time.monotonic()
   try:
    w=clients[i];await w.send(json.dumps([k,0,rev[i]]))
    async with asyncio.timeout(float(os.getenv("SYNC_TIMEOUT","45"))):
     while True:
      m=json.loads(await w.recv())
      if m[0]!=k:continue
      if m[1]!=200:return False
      if os.getenv("V96") and k==1:
       state=m[2]["full"]
       assert state["mode"]==("answer" if i%2 else "ask")
       assert state["balance"]==(1000000 if os.getenv("MIX96") and i%10==0 else 0)
      if isinstance(m[2],dict):rev[i]=m[2].get('v',rev[i])
      return 1000*(time.monotonic()-begin)
   except (TimeoutError,websockets.ConnectionClosed):return False
  for phase,rounds in [('cold',1),('warm',int(os.getenv("ROUNDS","10")))]:
   ms=[]
   for k in range(rounds):
    step=await asyncio.gather(*(call(i,k+(1 if phase=='cold' else 2)) for i in range(n)))
    ms+=step
    cost=rpc("cost")
    counts.append(cost)
    print(json.dumps(dict(version=version,n=n,phase=phase,k=k,ms=sorted(round(t,2) for t in step if t),**cost)),file=sys.stderr,flush=True)
   if not rounds:continue
   ok=sorted(t for t in ms if t is not False)
   print(json.dumps(dict(version=version,n=n,phase=phase,total=len(ms),ok=len(ok),median=round(statistics.median(ok),2) if ok else None,p95=round(ok[math.ceil(.95*len(ok))-1],2) if ok else None,maximum=round(max(ok),2) if ok else None,p99=round(ok[math.ceil(.99*len(ok))-1],2) if ok else None,**{key:sum(x[key] for x in counts) for key in counts[0]})),flush=True)
   counts=[]
   if phase=="cold" and os.getenv("SILENT"):
    await asyncio.sleep(int(os.getenv("SILENT")))
    pongs=await asyncio.gather(*(w.ping() for w in clients))
    await asyncio.wait_for(asyncio.gather(*pongs),10)
    assert all(w.close_code is None for w in clients)
    print(json.dumps(dict(version=version,n=n,phase="silent",seconds=int(os.getenv("SILENT")),**rpc('cost'))),flush=True)
  if plan:
   start=time.monotonic()
   samples=[]
   async def replay(i,marks):
    prev=0
    for j,t in enumerate(marks):
     due=time.monotonic()+(t-prev)/1000
     if due>start+60.002:return
     await asyncio.sleep(max(0,due-time.monotonic()))
     samples.append(await call(i,100+j))
     prev=t
   await asyncio.gather(*(replay(i,marks) for i,marks in enumerate(plan)))
   elapsed=time.monotonic()-start
   ok=sorted(t for t in samples if t)
   print(json.dumps(dict(version=version,n=n,phase="idle-loop",window=60,elapsed=round(elapsed,2),planned=sum(map(len,plan)),total=len(samples),ok=len(ok),p95=round(ok[math.ceil(.95*len(ok))-1],2) if ok else None,**rpc("cost"))),flush=True)
 finally:
  await asyncio.gather(*(w.close() for w in clients),return_exceptions=True)
  proc.stdin.close();proc.wait(timeout=10)
for n in map(int,os.getenv("SIZES","4,10,30,100,300").split(",")):
 for v in (sys.argv[1:] or ['fast','new']):asyncio.run(test(v,n))
