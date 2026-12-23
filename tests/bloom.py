from playwright.sync_api import sync_playwright
from PIL import Image,ImageDraw,ImageFont
import os,subprocess,json,sys,io,time,pathlib
W=int(sys.argv[1]);H=840
url='https://local.ne3xs.test/'
font=ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',15 if W<500 else 20,index=0)
with sync_playwright() as pw:
 def launch():return pw.chromium.launch(executable_path=os.getenv('CHROME','/tmp/new/chromium'),args=['--no-sandbox','--single-process','--disable-gpu','--no-zygote','--disable-dev-shm-usage'])
 for case in ['quiet']:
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
  enc=subprocess.Popen(['ffmpeg','-loglevel','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H+46}','-r','8','-i','-','-c:v','libx264','-threads','2','-preset','veryfast','-pix_fmt','yuv420p',f'/tmp/{W}{case}.mp4'],stdin=subprocess.PIPE)
  def film(p,label,n=14):
   print(label,p.locator('#lease').inner_text(),flush=True)
   for i in range(n):
    t=time.time();im=Image.new('RGB',(W,H+46),'#312658');im.paste(Image.open(io.BytesIO(p.screenshot())),(0,46))
    ImageDraw.Draw(im).text((16,9),label,font=font,fill='white')
    enc.stdin.write(im.tobytes());p.wait_for_timeout(max(1,125-(time.time()-t)*1000))
  a=page(0);bb=page(1);a.wait_for_selector('#hist button',state='attached')
  a.locator('#hist button').first.evaluate('e=>e.click()')
  film(a,'A  ·  B の回答を受信');a.screenshot(path=f'/tmp/brand{W}.png')
  a.click('[data-a=opinion]');a.get_by_text('配信待ち',exact=False).first.wait_for();film(a,'A  ·  別の意見を依頼 → 配信待ち')
  c=page(2);c.wait_for_selector('article [data-a=open]')
  film(c,'C  ·  自動配信を受信',9)
  c.click('article [data-a=open]')
  hint=c.locator('#lease')
  assert hint.is_hidden()
  d=page(3)
  assert not d.is_visible('article [data-a=open]')
  c.fill('#composer textarea','いつもとは違う駅で降りて、')
  film(c,'C  ·  入力中は時間を表示しません',14)
  assert hint.is_hidden()
  until=time.monotonic()+12
  while not pulses and time.monotonic()<until:c.wait_for_timeout(200)
  assert pulses
  film(c,'C  ·  手を止めても、すぐには知らせません',10)
  assert hint.is_hidden()
  hint.wait_for(state='visible',timeout=35000)
  assert 'まもなく' in hint.inner_text()
  c.screenshot(path=f'/tmp/notice{W}.png')
  film(c,'C  ·  期限が近づくと短い案内を表示',15)
  first=pulses[-1]['deadline']
  c.fill('#composer textarea','いつもとは違う駅で降りて、小さな')
  assert hint.is_hidden() and not hint.text_content()
  film(c,'C  ·  入力を再開すると案内が消えます',12)
  c.fill('#composer textarea','いつもとは違う駅で降りて、小さなパン屋さんを探します。')
  film(c,'C  ·  続けて入力しても表示はありません',10)
  assert hint.is_hidden()
  film(d,'D  ·  C が入力中のため待機',9)
  assert not d.is_visible('article [data-a=open]')
  hint.wait_for(state='visible',timeout=40000)
  assert pulses[-1]['deadline']>first
  film(c,'C  ·  再び手を止めると、期限直前に案内',14)
  d.wait_for_selector('article [data-a=open]',timeout=65000)
  assert clocks[-1]['assigned']>=pulses[-1]['deadline'],(clocks[-1],pulses[-1])
  print('reassigned',clocks[-1])
  film(d,'D  ·  最終通知から30秒経過後に再配信')
  d.click('article [data-a=open]')
  msg='お気に入りの音楽を流して、朝ごはんを作ります。'
  for i in range(0,len(msg),6):
   d.fill('#composer textarea',msg[:i+6]);film(d,'D  ·  同じ質問に回答',3)
  d.click('#send');film(d,'D  ·  回答を送信',9)
  a.get_by_text(msg,exact=True).first.wait_for(timeout=35000)
  assert a.locator('.replyText').count()==2 and a.locator('[data-a=opinion]').count()==1
  film(a,'A  ·  B と D の回答が同じ質問に到着',24)
  enc.stdin.close();assert enc.wait()==0
  for browser in browsers:browser.close()
  proc.terminate();print('PASS',case,flush=True)
