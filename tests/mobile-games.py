from playwright.sync_api import sync_playwright
from PIL import Image,ImageDraw,ImageFont
import os,subprocess,json,sys,io,time,pathlib
W=int(sys.argv[1]);H=840
url='https://local.ne3xs.test/'
font=ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',15 if W<500 else 20,index=0)
with sync_playwright() as pw:
 def launch():return pw.chromium.launch(executable_path=os.getenv('CHROME','/tmp/new/chromium'),args=['--no-sandbox','--single-process','--disable-gpu','--no-zygote','--disable-dev-shm-usage'])
 for case in ['bloom']:
  os.environ['SHORT_DEMO']='1'; pulses=[]; clocks=[]
  proc=subprocess.Popen(['node','tests/handoff-stdio.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
  tokens=json.loads(proc.stdout.readline())
  def route(r):
   req=r.request
   if not req.url.startswith(url):return r.abort()
   path=req.url[len(url):].split('?')[0]
   if not path.startswith('api/'):
    if path in ['','style.css','ui.js','context.mjs','links.mjs','recover.mjs','replica.mjs','socket.mjs']:
     return r.fulfill(path='nexus/'+(path or 'index.html'),content_type='text/javascript' if path.endswith('mjs') else None)
    return r.abort()
   print(json.dumps(dict(url=req.url,headers=req.all_headers(),method=req.method,body=req.post_data)),file=proc.stdin,flush=True)
   v=json.loads(proc.stdout.readline())
   if req.method=='POST' or v['status']!=200:print(path,v['status'],v['body'][:90],flush=True)
   demo=v.pop("demo",None)
   if demo and demo.get('assigned'):
    clocks.append(demo)
    if 'typing=' in req.url:
     print('typing',demo,flush=True);pulses.append(demo)
   r.fulfill(**v)
  browsers=[]
  def page(i):
   b=launch();browsers.append(b)
   c=b.new_context(viewport=dict(width=W,height=H),has_touch=W<500,is_mobile=W<500,color_scheme='dark' if W<500 else 'light')
   c.add_cookies([dict(name='__Host-ne3xs',value=tokens[i],url=url,secure=True)])
   c.add_init_script('window.WebSocket=undefined')
   c.route('**/*',route)
   p=c.new_page();p.on('pageerror',lambda e:print(e,flush=True));p.set_default_timeout(14000);p.goto(url);return p
  p=page(0);p.wait_for_selector('#hist button',state='attached')
  p.locator('#hist button').first.evaluate('e=>e.click()')
  p.wait_for_selector('.actions [data-a=more]')
  p.screenshot(path=f'/tmp/replies{W}.png')
  p.click('.actions [data-a=more]');p.wait_for_selector('[data-a=context]');p.click('[data-a=stars]');p.wait_for_selector('.ratingPick');p.keyboard.press('Escape')
  for i in range(3):
   p.click('#games');p.wait_for_selector('[data-game]')
   if not i:p.screenshot(path=f'/tmp/games{W}.png')
   p.click(f'[data-game="{i}"]');p.wait_for_selector('#roundTiles')
   first=p.inner_text('#roundTiles');p.click('#redeal');assert first!=p.inner_text('#roundTiles')
   p.click('#apply');p.wait_for_selector('dialog',state='hidden')
   text=p.input_value('#composer textarea');print(text);assert '✦' in text
   p.fill('#composer textarea','')
  print('PASS menus')
  for i in (1,2):
   other=page(i+1)
   other.wait_for_selector('#feed h2')
   p.click('#games');p.click(f'[data-game="{i}"]');p.click('#apply')
   text=p.input_value('#composer textarea');p.click('#send')
   if p.is_visible('dialog #apply'):p.click('#apply')
   p.wait_for_selector('.bubble .roundCard')
   other.wait_for_selector('article [data-a=open]',timeout=25000)
   title=text.split(" ✦ ")[0]
   for _ in range(3):
    other.wait_for_selector("article [data-a=open]",timeout=25000)
    if title in other.inner_text("article"):break
    print("Skip previous",other.inner_text("article")[:55]);other.click("article [data-a=skip]");other.wait_for_timeout(800)
   assert title in other.inner_text("article")
   other.click('article [data-a=open]');other.wait_for_selector('.bubble .roundCard')
   reply='一つ目。知らない世界を見たいから。' if i==1 else 'ポケットの中で、小さな星が光った。'
   other.fill('#composer textarea',reply);other.click('#send')
   p.get_by_text(reply,exact=True).first.wait_for(timeout=30000)
   p.screenshot(path=f'/tmp/newgame{W}-{i}.png')
   print('PASS game',i)
  for browser in browsers:browser.close()
  proc.terminate()
