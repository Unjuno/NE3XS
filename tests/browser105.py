from playwright.sync_api import sync_playwright
import base64,os,subprocess,json,sys,io,time,pathlib
pathlib.Path("scroll").mkdir(exist_ok=True)
version,run=sys.argv[1:3];src=("../bench96/nexus/" if os.getenv("V96") else "../bench95/nexus/" if os.getenv("V95") else "../bench94/nexus/" if os.getenv("V94") else "../bench93/nexus/") if version=='base' else "../release/nexus/" if version=="old" else "../bench92/nexus/" if version=="fast" else "nexus/";W=390;H=844
if os.getenv('LAB102'):src='../'+os.environ['LAB102']+'/nexus/'
url='https://local.ne3xs.test/'
with sync_playwright() as pw:
 def launch():return pw.chromium.launch(executable_path=os.getenv('CHROME',os.path.abspath('tmp/new/chromium')),args=['--ignore-certificate-errors','--no-proxy-server','--no-sandbox','--single-process','--disable-gpu','--no-zygote','--disable-dev-shm-usage'])
 for case in ['first']:
  proc=subprocess.Popen(['node','tests/browser105.mjs',version],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
  url='https://localhost:'+proc.stdout.readline().strip()+'/'
  errors=[];records=[];stage='setup';T=time.perf_counter
  def route(r):
   req=r.request
   if not req.url.startswith(url):return r.abort()
   if req.resource_type=='document' and req.url==url:return r.continue_()
   path=req.url[len(url):].split('?')[0]
   if not path.startswith('api/'):
    if path in ['','crystal.png','style.css','ui.js','context.mjs','links.mjs','recover.mjs','replica.mjs','socket.mjs']:
     return r.fulfill(path=src+(path or 'index.html'),content_type='text/javascript' if path.endswith('mjs') else None)
    return r.abort()
   start=time.perf_counter()
   print(json.dumps(dict(url=req.url,headers={**req.all_headers(),"cf-connecting-ip":nets[req.frame.page]},method=req.method,binary=base64.b64encode(req.post_data_buffer or b'').decode())),file=proc.stdin,flush=True)
   v=json.loads(proc.stdout.readline())
   if req.method=='POST' or v['status']!=200:print(path,v['status'],round((time.perf_counter()-start)*1000,2),flush=True)
   v['body']=base64.b64decode(v['body'])
   if path.startswith('api/sync/') and v['status']==200 and v['body']:
    for row in json.loads(v['body']).get('replies',[]):
     if isinstance(row,dict) and set(row)-{'id','p','mine','body','media','tipped'}:errors.append('unexpected response fields '+str(row.keys()))
   if path=='api/reply' and v['status']==200:assert set(json.loads(v['body']))=={'id','ok'}
   if v['status']>=400:print(v['body'][:80])
   records.append(dict(stage=stage,path=path,status=v["status"],up=len(req.post_data_buffer or b''),down=len(v['body']),**v.pop('stats')))
   r.fulfill(**v)
  browsers=[]; clips={};nets={}
  def page(i):
   W=390 if i in ((0,3) if int(run)%2==0 else (0,2)) else 1280
   if os.getenv("DESIGN90") or os.getenv("WALLET90"):W,screenH=(375,812) if W<500 else (1280,800)
   else:screenH=H
   b=launch();browsers.append(b)
   c=b.new_context(ignore_https_errors=True,locale="ja-JP",viewport=dict(width=W,height=screenH),has_touch=W<500,is_mobile=W<500,color_scheme=('dark' if os.getenv('DARK') else 'light') if os.getenv('DESIGN90') else ('dark' if W<500 else 'light'))
   c.set_extra_http_headers({'x-test-ip':["192.0.2.1","198.51.100.1","203.0.113.1","203.0.113.2"][i]})
   c.add_init_script(''+('window.WebSocket=undefined;' if run=='http' else '')+'localStorage.theme="dark"')
   c.route('**/*',route)
   p=c.new_page();p.on('console',lambda msg:print(msg.text[:130]) if msg.type=='error' else None);nets[p]=["192.0.2.1","198.51.100.1","203.0.113.1","203.0.113.2"][i];p.on('pageerror',lambda e: errors.append(str(e)));p.set_default_timeout(18000)
   session=c.new_cdp_session(p)
   session.send('WebAuthn.enable')
   session.send('WebAuthn.addVirtualAuthenticator',{'options':{'protocol':'ctap2','transport':'internal','hasResidentKey':True,'hasUserVerification':True,'isUserVerified':True,'automaticPresenceSimulation':True}})
   p.goto(url);p.wait_for_selector('#composer textarea')
   return p
  def frame(p,label,*args):print(label,flush=True);p.wait_for_timeout(150)
  def register(p,mode):
   p.click('#model [data-id=answer]' if mode=='answer' else '#account')
   p.check('#age');p.click('#apply');p.wait_for_selector('dialog',state='hidden');p.wait_for_selector('body:not(.guest)')
  def shot(p,name):
   p.wait_for_timeout(430);print(name,p.inner_text('#balance'),p.inner_text('#price'),flush=True)
   p.screenshot(path=f'first/shots/{W}-{name}.png')
  def rpc(k):
   print(k,file=proc.stdin,flush=True);return json.loads(proc.stdout.readline())
  out=('../bench102/'+os.environ['LAB102'] if os.getenv('LAB102') else '../bench98/'+os.environ['EDGE98'] if os.getenv('EDGE98') else '../bench97/'+os.environ['WORKER97'] if os.getenv('WORKER97') else '../bench96/' if os.getenv('V96') else '../bench95/' if os.getenv('V95') else '../bench94/' if os.getenv('V94') else '../bench92/')+version+run
  def snap(p,key):
   p.screenshot(path=out+key+'.png')
  def post(p,text):
   p.fill('#composer textarea',text);t=T();p.click('#send');p.wait_for_selector('.bubble');return t
  def see(p,q):p.locator('#quickQuestion').filter(has_text=q).wait_for(timeout=25000)
  def send(p,text):
   p.fill('#quick textarea',text);p.click('#quick button[type=submit]')
  background=int(os.getenv('BACKGROUND','0'))
  if background:assert rpc('seed '+str(background))
  a,b,c,d=[page(i) for i in range(4)]
  for i,p in enumerate([a,b,c,d]):register(p,'ask' if i==0 else 'answer')
  if os.getenv("UI94"):
   a.set_viewport_size(dict(width=375,height=812))
   a.emulate_media(color_scheme="dark" if os.getenv("DARK") else "light",reduced_motion="reduce" if os.getenv("REDUCE") else "no-preference")
   assert not a.locator('#earnRow').is_visible()
  if os.getenv('FREE91'):
   assert rpc('returning')
   for tab in (a,b,c,d):tab.reload();tab.wait_for_selector('body:not(.guest)')
   a.wait_for_function("document.querySelector('#price').textContent==='無料枠'")
   a.click('#boost');assert '無料枠' not in a.inner_text('#price');a.click('#boost')
  if os.getenv('IDLE93'):
   a.wait_for_timeout(1800)
   rpc('cost')
   a.wait_for_timeout(60000)
   print('idle-cost',json.dumps(rpc('cost')))
  a.wait_for_timeout(400);assert rpc("stats")["connections"]==background+(8 if os.getenv('FREE91') else 4);rpc('start');stage='queue'
  one='雨の日に聴きたい音楽は？';two='晴れた休日、どこに出かけたい？'
  t1=post(a,one)
  for p in (b,c,d):see(p,one)
  print('delivered')
  a.click('.offerSwitch')
  draft='窓を開けて、静かなピアノ曲を聴きたいです。'
  c.fill('#quick textarea',draft);c.eval_on_selector('#quick textarea','e=>e.setSelectionRange(2,5)')
  gap=int(run)==14
  if gap:
   a.context.set_offline(True);assert rpc('cutA')
  cut=int(run)>10 and not gap
  if cut:
   c.context.set_offline(True);assert rpc('cut')
  send(b,'雨音に合うボサノバが好きです。')
  if gap:
   b.wait_for_timeout(900)
   assert not a.locator('.answerStream article').count()
   a.context.set_offline(False)
  a.wait_for_selector('.answerStream article');f1=T()-t1
  print('first',f1)
  if version in ("new","base","fast"):
   assert not a.locator('#threadTray strong').count();assert a.locator('.moreWaiting .waiting').count()==1
   assert a.locator('.offerSwitch').get_attribute('aria-checked')=='false'
  b.click('#model [data-id=ask]');b.wait_for_selector('#composer textarea:visible')
  t2=post(b,two)
  if cut:
   d.wait_for_timeout(500)
   assert c.input_value('#quick textarea')==draft
   start=T();c.context.set_offline(False)
   while T()-start<4.8 and rpc('stats')['connections']<background+5:c.wait_for_timeout(100)
   print('reopened',T()-start,rpc('stats')['connections'])
   assert rpc('stats')['connections']>=background+5
  d.wait_for_timeout(max(0,5500-(T()-t2)*1000))
  snap(c,'-draft');snap(d,'-queue')
  assert c.input_value('#quick textarea')==draft and c.inner_text('#quickQuestion')==one
  assert c.eval_on_selector('#quick textarea','e=>e===document.activeElement&&e.selectionStart===2&&e.selectionEnd===5')
  shown=d.locator('#quickQuestion').inner_text()
  print('shown',shown)
  send(d,'川辺の遊歩道を歩きたいです。' if shown==two else '落ち着いたジャズです。')
  c.click('#quick button[type=submit]')
  f2=None
  toastChecked=False
  while T()-t2<13:
   if f2==None and b.locator('.answerStream article').count():f2=T()-t2
   if version in ("new","base","fast") and not toastChecked and a.locator('.answerStream article').count()==2:
    assert not a.locator('#threadTray>div').count()
    toastChecked=True;print('PASS no toast on active thread and waiting')
   b.wait_for_timeout(100)
  if version in ("new","base","fast"):assert toastChecked
  counts=[p.locator('.answerStream article').count() for p in (a,b)]
  snap(a,'-results');snap(b,'-second');snap(d,'-end')
  print('end',counts,f2,errors)
  assert sum(counts)==3 and not errors
  assert [2,1]==counts
  assert draft in a.inner_text('.answerStream')
  if os.getenv("EDGE98") or os.getenv("LAB102"):
   assert not c.locator("#hist button").count() and not d.locator("#hist button").count()
   assert a.locator("#hist button").count()
   before=rpc('audit')
   print("ledger",before)
   assert before==dict(accounts=4+background,answers=3,net=0,wallets=3000000,low=0,rewards=3,unique_rewards=3,missing=0)
   assert not a.locator('[data-a=thanks],.pager').count()
   a.click('#menu');a.click('#settings')
   assert not a.locator('[data-a=export],[data-a=import],[name=backup]').count()
   assert a.locator('[name=offers]').count()
   assert a.locator('#replica-status').count()
   b.locator('#settings').evaluate('el=>el.click()')
   assert b.locator('[name=shortcut]').count() and b.locator('[name=offers]').count()
   b.click('#x')
   a.click('#x')
  if gap:
   assert rpc('stats')['connections']==background+5
   assert 'ボサノバ' in a.inner_text('.answerStream')
   audit=rpc('audit');print('ledger',audit)
   assert audit==dict(accounts=4+background,answers=3,net=0,wallets=3000000,low=0,rewards=3,unique_rewards=3,missing=0)
   print('PASS offline first answer recovered, both answers present')
  if version!='old':assert shown==two and counts==[2,1]
  assert rpc("stats")["live"]==background+4
  json.dump(dict(times=[f1,f2],counts=counts,shown=shown,stats=rpc("stats")),open(out+'.json','w'))
  for browser in browsers:browser.close()
  proc.stdin.close();proc.wait(timeout=6)
