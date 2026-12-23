# From repo root with Node 24, ws, Python Playwright and CHROME set to Chromium:
# lab=$(mktemp -d)
# git show 1933666:nexus/ui.js > "$lab/old.js"
# openssl req -x509 -newkey rsa:2048 -nodes -keyout "$lab/key" -out "$lab/cert" -days 1 -subj /CN=localhost
# for run in old new; do python tests/reconnect.py "$lab" "$run"; done
# python tests/reconnect-results.py "$lab/old" "$lab/new"
from playwright.sync_api import sync_playwright
from pathlib import Path
import base64,os,sys,subprocess,json,time
# Append 390 or 1280 to the invocation for a three-answer burst.
width_arg=int(sys.argv[3]) if len(sys.argv)>3 else None
count=1 if width_arg else 2
lab=Path(sys.argv[1]); name=sys.argv[2]
out=lab/name;out.mkdir(exist_ok=True)
worker=os.getenv('LAB_WORKER')
server=subprocess.Popen(['node','tests/ws-lab.mjs' if worker else 'tests/reconnect-server.mjs',str(lab),worker or (str(lab/'old.js') if name.startswith('old') else 'nexus/ui.js'),'burst' if width_arg else 'pair'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
cfg=json.loads(server.stdout.readline());url='https://127.0.0.1:'+str(cfg['port'])
def control(command):
 print(command,file=server.stdin,flush=True);return server.stdout.readline()
def stamp():return round(time.time()*1000)
def run():
 with sync_playwright() as pw:
  ps=[];frames=[];sockets=[];errors=[]
  for i,width in enumerate([width_arg or 390,1280,390,1280]):
   b=pw.chromium.launch(executable_path=os.getenv('CHROME'),args=['--no-sandbox','--no-zygote','--single-process','--disable-gpu','--no-proxy-server','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
   c=b.new_context(viewport=dict(width=width,height=840),is_mobile=width==390,has_touch=width==390,ignore_https_errors=True,color_scheme='dark' if width==390 else 'light')
   c.route('**/*',lambda route:route.continue_() if route.request.url.startswith(url+'/') else route.abort())
   c.add_cookies([dict(name='__Host-ne3xs',value=cfg['tokens'][i],url=url+'/',secure=True)])
   p=c.new_page();ps.append(p);p.set_default_timeout(9000)
   p.on('pageerror',lambda e:errors.append(str(e)))
   p.on('console',lambda msg:print(msg.text[:90]) if msg.type=='error' else None)
   p.add_init_script("""window.trace=[];for(const ev of ['online','offline'])addEventListener(ev,()=>trace.push([Date.now(),ev]));
   new MutationObserver(()=>{for(let i=1;i<=document.querySelectorAll('.replyText').length;i++)if(!trace.some(t=>t[1]==='reply'+i))trace.push([Date.now(),'reply'+i]);
   if(document.querySelector('.replyText')&&!trace.some(t=>t[1]==='visible'))trace.push([Date.now(),'visible'])}).observe(document,{subtree:true,childList:true});
   const WS=WebSocket; window.WebSocket=class extends WS{constructor(...args){super(...args);trace.push([Date.now(),"construct"]);
   for(const ev of ['open','close','message'])this.addEventListener(ev,(e)=>{if(ev==='message' && JSON.parse(e.data)[1]!==200)return;trace.push([Date.now(),ev]);});}};""")
   if i<count:
    session=c.new_cdp_session(p)
    session.send("Network.enable")
    for ev in ("webSocketCreated","webSocketWillSendHandshakeRequest","webSocketHandshakeResponseReceived"):
     session.on("Network."+ev,lambda e,n=ev:print("PHASE",n,round(e.get("timestamp",time.monotonic())*1000)))
    def record(e,s=session,j=i):
     s.send('Page.screencastFrameAck',{'sessionId':e['sessionId']})
     ts=round(e['metadata'].get('timestamp',time.time())*1000)
     (out/f'clip{j}-{ts}.jpg').write_bytes(base64.b64decode(e['data']))
    session.on('Page.screencastFrame',record)
    session.send('Page.startScreencast',{'format':'jpeg','quality':91,'maxWidth':width,'maxHeight':840})
   p.goto(url+'/' );p.wait_for_selector('body:not(.guest)')
   print('ready',i)
  def traced(p,event):
   end=time.monotonic()+16
   while not p.evaluate('name=>trace.some(t=>t[1]===name)',event):
    if time.monotonic()>=end:raise TimeoutError((event,p.evaluate("trace")))
    p.wait_for_timeout(75)
  def shot(i,label):
   p=ps[i];f=label+str(i)+'.jpg';p.screenshot(path=str(out/f),quality=92)
   frames.append([stamp(),i,label])
  for i,p in enumerate(ps):
   if i<count:p.locator('#hist button').first.evaluate('e=>e.click()')
   else:p.click('article [data-a=open]')
   p.wait_for_selector('.bubble')
   traced(p,'open')
   shot(i,'start')
  for p in ps[:count]:p.context.set_offline(True)
  assert control('cut').strip()=='cut'
  for i,p in enumerate(ps[:count]):
   traced(p,'close');shot(i,'offline')
  print('disconnected')
  msgs=['川沿いを散歩して、朝の光を浴びます。','音楽を聴く。','豆を挽く。']
  if not width_arg:msgs[1]="窓辺で雨音を聴きながら、本を読みます。"
  def answer(i):
   p=ps[i];p.evaluate("document.querySelector('#send').addEventListener('click',()=>trace.push([Date.now(),'send']),{once:true})")
   p.click('#send');p.wait_for_selector('.replyText');shot(i,'sent')
  for i in range(count,4):
   ps[i].fill('#composer textarea',msgs[i-count]);shot(i,'draft')
   if not width_arg or i==1:answer(i)
  ps[0].wait_for_timeout(max(0,int(os.getenv("CUT_MS","7000"))-(stamp()-frames[4][0])))
  for i in range(count):
   assert ps[i].locator('.replyText').count()==0
   shot(i,'missed')
  for p in ps[:count]:p.context.set_offline(False)
  print('online',stamp())
  for i in range(count):
   ps[i].wait_for_selector('.replyText',timeout=15000);shot(i,'restored')
  t0=[next(v[0] for v in p.evaluate('trace') if v[1]=='online') for p in ps[:count]]
  print('recovery',t0)
  if width_arg:
   for i,offset in [(2,2400),(3,int(os.getenv("THIRD_MS","5100")))]:
    ps[0].wait_for_timeout(max(0,t0[0]+offset-stamp()));answer(i)
   ps[0].wait_for_selector('.replyText >> nth=2',timeout=75000)
   print(ps[0].locator(".replyText").all_text_contents())
   assert all(text.startswith(msg[:4]) for text,msg in zip(ps[0].locator(".replyText").all_text_contents(),msgs))
   print('received',ps[0].evaluate('trace'))
  while stamp()<max(t0)+int(os.getenv("WINDOW_MS","75000"))+100:ps[0].wait_for_timeout(500)
  for i,p in enumerate(ps[:count]):
   assert p.locator('.replyText').count()==(3 if width_arg else 1);shot(i,'end')
  traces=[p.evaluate('trace') for p in ps]
  result=dict(traces=traces,window=int(os.getenv("WINDOW_MS","75000")),events=json.loads(control('log')),frames=frames,errors=errors)
  (out/'data.json').write_text(json.dumps(result))
  print('complete',errors)
  for i in range(count):
   print(i,[(v[1],v[0]-t0[i]) for v in traces[i] if v[1]!='message' or 0<v[0]-t0[i]<1500])
   assert any(t>=t0[i] and ev=='message' for t,ev in traces[i])
  assert not errors
try:run()
finally:
 server.stdin.close()
 try:server.wait(timeout=6)
 except subprocess.TimeoutExpired:server.terminate()
