from playwright.sync_api import sync_playwright
import base64,os,subprocess,json,sys,io,time,pathlib
pathlib.Path("scroll").mkdir(exist_ok=True)
W=int(sys.argv[1]);H=840
url='https://local.ne3xs.test/'
with sync_playwright() as pw:
 def launch():return pw.chromium.launch(executable_path=os.getenv('CHROME','/tmp/new/chromium'),args=['--no-sandbox','--single-process','--disable-gpu','--no-zygote','--disable-dev-shm-usage'])
 for case in ['first']:
  proc=subprocess.Popen(['node','tests/stdio.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
  errors=[]
  def route(r):
   req=r.request
   if not req.url.startswith(url):return r.abort()
   path=req.url[len(url):].split('?')[0]
   if path=='ui.js':
    return r.fulfill(body=pathlib.Path('nexus/ui.js').read_text()+'\nwindow.testRender=render;window.testInbox=()=>data.prompts.filter(p=>!p.mine).map(p=>p.body);',content_type='text/javascript')
   if not path.startswith('api/'):
    if path in ['','style.css','ui.js','context.mjs','links.mjs','recover.mjs','replica.mjs','socket.mjs']:
     return r.fulfill(path='nexus/'+(path or 'index.html'),content_type='text/javascript' if path.endswith('mjs') else None)
    return r.abort()
   print(json.dumps(dict(url=req.url,headers={**req.all_headers(),"cf-connecting-ip":nets[req.frame.page]},method=req.method,binary=base64.b64encode(req.post_data_buffer or b'').decode())),file=proc.stdin,flush=True)
   v=json.loads(proc.stdout.readline())
   if req.method=='POST' or v['status']!=200:print(path,v['status'],flush=True)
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
  def shot(name):
   a.wait_for_timeout(1550)
   print(name,a.evaluate("""()=>{let x=document.querySelector('#scroll');return [x.scrollTop,x.scrollHeight,x.clientHeight,x.scrollWidth,x.clientWidth]}"""),flush=True)
   a.screenshot(path=f'scroll/{W}-{name}.png')
   assert a.evaluate("document.querySelector('#scroll').scrollWidth<=document.querySelector('#scroll').clientWidth")
  a=page(0);register(a,'ask')
  positions=[]
  for mode in ['ask','answer','ask']:
   a.click('#model [data-id='+mode+']')
   a.wait_for_timeout(700)
   positions.append(a.locator("#model").bounding_box())
   assert a.evaluate("document.documentElement.scrollWidth<=innerWidth")
   print(W,mode,a.evaluate("""()=>['#model','#balance','#account','#hero','#workspace','#composer','#feed'].map(s=>{let {x,y,width,height}=document.querySelector(s).getBoundingClientRect();return [x,y,width,height].map(Math.round)})"""))
   a.screenshot(path=f'scroll/{sys.argv[2]}-{W}-{mode}.png')
  assert not errors and positions[0]==positions[1]==positions[2],positions
  print(errors)
  proc.terminate()
