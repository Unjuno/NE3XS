"""Read-only sync load over loopback TLS. No external network or real credentials."""
import asyncio, aiohttp, json, math, statistics, subprocess, sys, time
async def run(version,n=50,rounds=60):
 child=subprocess.Popen(['node','tests/run92.mjs',version],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
 def rpc(s):
  print(s,file=child.stdin,flush=True)
  return json.loads(child.stdout.readline())
 try:
  url='https://127.0.0.1:'+child.stdout.readline().strip()+'/api/sync/events?cursor=0'
  people=rpc('seed '+str(n))
  results=[]
  async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=8)) as client:
   async def call(token):
    begin=time.monotonic()
    try:
     async with client.get(url,ssl=False,allow_redirects=False,headers={'Cookie':'__Host-ne3xs='+token,'X-Ne3xs-Client':'1','X-Ne3xs-UI':'simple','X-Ne3xs-Revision':'-'}) as req:
      body=await req.json()
      if req.status!=200 or body.get('balance')!=0:return None
      return 1000*(time.monotonic()-begin)
    except (aiohttp.ClientError,asyncio.TimeoutError):return None
   for i in range(rounds):results.extend(await asyncio.gather(*map(call,people)))
  ok=sorted(r for r in results if r!=None)
  print(json.dumps(dict(version=version,n=n,total=n*rounds,ok=len(ok),median=round(statistics.median(ok),2),p95=round(ok[math.ceil(.95*len(ok))-1],2),maximum=round(max(ok),2),**rpc('cost'))),flush=True)
 finally:
  child.stdin.close();child.wait(timeout=10)
for v in sys.argv[1:] or ['fast','new']:asyncio.run(run(v))
