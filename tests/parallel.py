from playwright.sync_api import sync_playwright
import base64,os,subprocess,json,sys,io,time,pathlib
pathlib.Path("scroll").mkdir(exist_ok=True)
W=int(sys.argv[1]);H=844
url='https://local.ne3xs.test/'
with sync_playwright() as pw:
 def launch():return pw.chromium.launch(executable_path=os.getenv('CHROME',os.path.abspath('tmp/new/chromium')),args=['--no-sandbox','--single-process','--disable-gpu','--no-zygote','--disable-dev-shm-usage'])
 for case in ['first']:
  proc=subprocess.Popen(['node','tests/first-stdio.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
  errors=[]
  def route(r):
   req=r.request
   if not req.url.startswith(url):return r.abort()
   path=req.url[len(url):].split('?')[0]
   if not path.startswith('api/'):
    if path in ['','style.css','ui.js','context.mjs','links.mjs','recover.mjs','replica.mjs','socket.mjs']:
     return r.fulfill(path='nexus/'+(path or 'index.html'),content_type='text/javascript' if path.endswith('mjs') else None)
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
   r.fulfill(**v)
  browsers=[]; clips={};nets={}
  def page(i):
   b=launch();browsers.append(b)
   c=b.new_context(locale="ja-JP",viewport=dict(width=W,height=H),has_touch=W<500,is_mobile=W<500,color_scheme='dark' if W<500 else 'light')
   c.add_init_script('window.WebSocket=undefined;localStorage.theme="dark"')
   c.route('**/*',route)
   p=c.new_page();nets[p]=["192.0.2.1","198.51.100.1","203.0.113.1","203.0.113.2"][i];p.on('pageerror',lambda e: errors.append(str(e)));p.set_default_timeout(18000)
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
  a=page(0);register(a,'ask')

  a.fill('#composer textarea','週末に何を持っていく？');a.click('#send');a.wait_for_selector('.bubble')
  b=page(1);register(b,'ask')
  b.fill('#composer textarea','朝は何を飲む？');b.click('#send');b.wait_for_selector('.bubble')
  a.wait_for_selector('#quick textarea',timeout=28000);a.fill('#quick textarea','温かい紅茶')
  print(rpc('incoming'))
  a.wait_for_selector('.answerStream article',timeout=25000)
  assert a.input_value('#quick textarea')=='温かい紅茶'
  assert a.evaluate("document.activeElement===document.querySelector('#quick textarea')")
  a.click('#quick button[type=submit]')
  b.wait_for_selector('.answerStream article',timeout=25000)
  c=page(2);register(c,'ask')
  c.fill('#composer textarea','好きな季節は？');c.click('#send');c.wait_for_selector('.bubble')
  a.locator('#quickQuestion').filter(has_text='好きな季節').wait_for(timeout=28000)
  a.fill('#quick textarea','春です');a.click('#quick button[type=submit]')
  c.wait_for_selector('.answerStream article',timeout=25000)
  print('PASS',errors);assert not errors
  proc.stdin.close();proc.wait()
