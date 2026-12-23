from playwright.sync_api import sync_playwright
from PIL import Image,ImageDraw,ImageFont
import base64,os,subprocess,json,sys,io,time,pathlib
pathlib.Path("scroll").mkdir(exist_ok=True)
W=int(sys.argv[1]);H=840
url='https://local.ne3xs.test/'
font=ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',15 if W<500 else 20,index=0)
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
  import wave,math,struct
  def landscape(i):
   # Deterministic RGB test patterns to detect slot mixups.
   sky,sun,hill,water=[('#ffcfab','#fff3cf','#b65b59','#5d3658'),('#addde9','#fffbd9','#4b968f','#155469'),('#cac5fc','#ffdfae','#7368a9','#343655')][i]
   im=Image.new('RGB',(480,320),sky);canvas=ImageDraw.Draw(im)
   x=130+i*102
   canvas.ellipse((x-46,55,x+46,147),fill=sun)
   canvas.polygon([(0,180),(105,110+i*26),(248,201),(375,154-i*26),(480,183),(480,320),(0,320)],fill=hill)
   canvas.polygon([(0,191),(250,213),(480,183),(480,320),(0,320)],fill=water)
   for j in range(6):
    y=224+12*j;canvas.line((x-47+j*6,y,x+47-j*6,y),fill=sky,width=3)
   f=io.BytesIO();im.save(f,format="PNG")
   return dict(name=f"photo{i}.png",mimeType="image/png",buffer=f.getvalue())
  photo=landscape(0)
  wav=io.BytesIO()
  with wave.open(wav,'wb') as snd:
   snd.setparams((1,2,16000,0,'NONE','not compressed'))
   snd.writeframes(b''.join(struct.pack('<h',int(math.sin(i*.2)*9000)) for i in range(32000)))

  audio=dict(name='voice.wav',mimeType='audio/wav',buffer=wav.getvalue())
  items=[photo,audio,landscape(1),audio,landscape(2)]
  def add(p,form,files):
   p.set_input_files(form+' .pick input',files)
   p.wait_for_selector(form+' .clips button')
   assert p.locator(form+' .clips button').count()==len(files),p.inner_text('body')
   assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
  def view(p,selector):
   p.locator(selector).first.scroll_into_view_if_needed()
   assert p.locator(selector).first.evaluate("""el=>{const b=[...el.querySelectorAll("button")],r=b.map(x=>x.getBoundingClientRect());return b.map(x=>x.dataset.slot).join()==="0,2,4,1,3" && r[0].top===r[1].top && r[1].top===r[2].top && r[3].top===r[4].top && r[3].top>r[0].bottom && !document.querySelector(".pager input,.peek")}""")
   p.wait_for_function("""s=>{let root=document.querySelector(s);return root.querySelectorAll("img").length===3&&[...root.querySelectorAll("img")].every(i=>i.naturalWidth===480)&&[...root.querySelectorAll("time")].map(t=>t.textContent).join()==="0:02,0:02"}""",arg=selector)
   for i in [0,2,4]:
    p.click(selector+f' [data-slot="{i}"]')
    p.wait_for_selector('dialog.imageViewer[open] img')
    p.click('dialog.imageViewer button')
   for i in [1,3]:
    key=selector+f' [data-slot="{i}"]'
    p.click(key)
    p.wait_for_function("s=>document.querySelector(s+' audio').currentTime>0.1",arg=key)
    p.click(key)
    assert p.locator(key+" audio").evaluate("el=>el.paused")
   assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
  def fetch(p,key):
   return p.evaluate("""async id=>(await fetch('/api/files?post='+id+'&slot=0',{headers:{'X-NE3XS-Client':'1'}})).status""",key)
  a=page(0)
  a.set_input_files('#composer .pick input',items+[photo])
  a.wait_for_selector('output')
  assert not a.locator('.clips button').count()
  add(a,'#composer',items)
  a.locator('#composer .clips button').last.click()
  assert a.locator('#composer .clips button').count()==4
  a.set_input_files('#composer .pick input',items[-1])
  a.wait_for_selector('#composer .clips button:nth-child(5)')
  assert a.is_enabled('#send')
  a.fill('#composer textarea','この音に似合う景色は？')
  a.screenshot(path='/tmp/staged'+str(W)+'.png')
  b=page(1);register(b,'answer')
  c=page(2);register(c,'answer')
  d=page(3);register(d,'ask')
  a.click('#send');a.check('#age');a.click('#apply')
  a.wait_for_selector('.bubble')
  b.wait_for_selector('article .received',timeout=28000)
  c.wait_for_selector('article .received',timeout=28000)
  assert 'この音に似合う景色は？' in b.inner_text('#quickQuestion')
  pid=b.get_attribute('article [data-slot="0"]','data-post')
  assert fetch(d,pid)==404
  for other in (b,c):
   assert other.locator('article .received button').count()==5
   view(other,'article .received')
  print("PASS five files, two recipients, outsider denied")
  b.screenshot(path='/tmp/received'+str(W)+'.png')
  add(b,'#quick',items)
  assert b.is_enabled('#quick button[type=submit]')
  b.fill('#quick textarea','海が見える丘です。')
  b.click('#quick button[type=submit]')
  a.wait_for_selector('.response .received',timeout=30000)
  a.get_by_text('海が見える丘です。',exact=True).first.wait_for()
  rid=a.get_attribute('.response [data-slot="0"]','data-post')
  assert fetch(c,rid)==404
  view(a,'.response .received')
  print('PASS private quick reply')
  c.click('[data-a=open]')
  c.wait_for_selector('#composer')
  add(c,'#composer',items)
  c.fill('#composer textarea','画像と音声です')
  c.click('#send')
  a.wait_for_selector('.response:nth-child(2) .received',timeout=30000)
  assert a.locator('.response:first-child .received audio').count()==2
  a.get_by_text('画像と音声です',exact=True).first.wait_for()
  view(a,'.response:nth-child(2) .received')
  print('PASS full reply')
  for p in (a,b,c,d): assert not p.locator('[data-a=attach],#peerStatus,#peerPreview').count()
  for page in (a,c):
   page.eval_on_selector("#scroll","el=>el.scrollTop=0")
   page.wait_for_timeout(400)
  a.screenshot(path=f'scroll/media-{W}.png')
  c.screenshot(path=f'scroll/sent-{W}.png')
  for p in [a,b,c,d]:
   p.click('#account');p.click('[data-a=erase]');p.click('#apply')
   p.wait_for_url('**/#deleted')
   if p==a:assert fetch(c,pid)==404
  print("files",file=proc.stdin,flush=True)
  assert json.loads(proc.stdout.readline())==dict(objects=0,rows=0)
  assert not errors,errors
  print("PASS deletion, no objects",W)
  proc.terminate()
