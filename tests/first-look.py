from playwright.sync_api import sync_playwright
from PIL import Image,ImageDraw,ImageFont
import base64,os,subprocess,json,sys,io,time,pathlib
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
   if not path.startswith('api/'):
    if path in ['','style.css','ui.js','context.mjs','links.mjs','recover.mjs','replica.mjs','socket.mjs']:
     return r.fulfill(path='nexus/'+(path or 'index.html'),content_type='text/javascript' if path.endswith('mjs') else None)
    return r.abort()
   print(json.dumps(dict(url=req.url,headers=req.all_headers(),method=req.method,body=req.post_data)),file=proc.stdin,flush=True)
   v=json.loads(proc.stdout.readline())
   if req.method=='POST' or v['status']!=200:print(path,v['status'],flush=True)
   r.fulfill(**v)
  browsers=[]; clips={}
  def page(i):
   b=launch();browsers.append(b)
   c=b.new_context(viewport=dict(width=W,height=H),has_touch=W<500,is_mobile=W<500,color_scheme='dark' if W<500 else 'light')
   c.add_init_script('window.WebSocket=undefined')
   c.route('**/*',route)
   p=c.new_page();p.on('pageerror',lambda e: errors.append(str(e)));p.set_default_timeout(18000)
   session=c.new_cdp_session(p)
   session.send('WebAuthn.enable')
   session.send('WebAuthn.addVirtualAuthenticator',{'options':{'protocol':'ctap2','transport':'internal','hasResidentKey':True,'hasUserVerification':True,'isUserVerified':True,'automaticPresenceSimulation':True}})
   clips[p]=[]
   def capture(ev):
    session.send("Page.screencastFrameAck",{"sessionId":ev["sessionId"]})
    clips[p].append((time.monotonic(),ev["data"]))
   session.on("Page.screencastFrame",capture)
   session.send("Page.startScreencast",{"format":"jpeg","quality":93,"maxWidth":W,"maxHeight":H})
   p.goto(url);p.wait_for_selector('#firstLook')
   return p
  shots=[]
  def frame(p,label,seconds=1.6):
   print(label,flush=True)
   start=time.monotonic()-0.18
   p.wait_for_timeout(max(280,seconds*650))
   assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
   end=time.monotonic()
   frames=clips[p]
   assert frames
   for idx in range(round(seconds*10)):
    t=start+(end-start)*idx/(seconds*10)
    data=next((v for ts,v in reversed(frames) if ts<=t),frames[0][1])
    shots.append((data,label))
  def register(p,mode):
   p.click('#model [data-id=answer]' if mode=='answer' else '#account')
   p.check('#age');p.click('#apply');p.wait_for_selector('dialog',state='hidden');p.wait_for_selector('body:not(.guest)')
  def write(p,msg,label):
   for i in range(0,len(msg),3):
    p.fill('#composer textarea',msg[:i+3]);frame(p,label,0.3)
   p.click('#send')
  def receive(p,question):
   for _ in range(4):
    p.wait_for_selector('article [data-a=open]',timeout=32000)
    if question in p.inner_text('article'):break
    p.click('article [data-a=skip]');p.wait_for_timeout(900)
   assert question in p.inner_text('article')
   p.click('article [data-a=open]');p.wait_for_selector('.bubble')
  a=page(0)
  a.wait_for_timeout(500);a.screenshot(path=f'/tmp/landing{W}.png')
  frame(a,'01   初めての NE3XS  ·  質問と回答の例',3)
  a.click('#anotherSample');frame(a,'01   例を切り替える',2)
  a.click('#trySample');q=a.input_value('#composer textarea')
  assert q=='月にひとつ持っていくなら？'
  frame(a,'02   例を使って質問  ·  送信前に編集できます',2)
  a.click('#send');a.wait_for_selector('#age');frame(a,'02   初回登録  ·  パスキーを使う',2)
  b=page(1);register(b,'answer')
  c=page(2);register(c,'answer')
  a.check('#age');frame(a,'02   テスト用パスキーで登録して送信')
  a.click('#apply');a.wait_for_selector('body:not(.guest)');a.wait_for_selector('.bubble')
  frame(a,'03   A  ·  月に何を持っていく？')
  for p,text,name in [(b,'紙飛行機。月でも飛ぶのか試したい。','B'),(c,'地球の海の音を録音したプレーヤー。','C')]:
   receive(p,q);write(p,text,'03   '+name+'  ·  別のアカウントから回答')
   a.get_by_text(text,exact=True).first.wait_for(timeout=35000)
   frame(a,'03   A  ·  '+('最初の回答が到着' if p==b else '同じ問いに、違う視点が届く'),2.4)
  assert a.locator('.replyText').count()==2
  for p in [b,c]:p.click('#model [data-id=ask]');p.wait_for_selector('[data-id=ask][aria-pressed=true]')
  d=page(3);register(d,'ask')
  a.click('#model [data-id=answer]');a.wait_for_selector('#feed h2')
  q2='気分を変えたい朝、何をする？'
  d.fill('#composer textarea',q2);d.click('#send');d.wait_for_selector('.bubble')
  a.wait_for_selector('article [data-a=open]',timeout=30000)
  frame(a,'04   A  ·  回答に切り替え、D の質問を受信')
  receive(a,q2)
  reply='ひと駅だけ歩いて、パン屋さんに寄ります。'
  write(a,reply,'04   A  ·  今度は自分が答える')
  d.get_by_text(reply,exact=True).first.wait_for(timeout=35000)
  frame(d,'04   D  ·  A の回答を受信')
  b.click('#model [data-id=answer]');b.wait_for_selector('#feed h2')
  a.click('#games');a.wait_for_selector('[data-game]');frame(a,'05   A  ·  遊ぶからゲームを選択',2)
  a.click('[data-game="2"]');a.wait_for_selector('#roundTiles')
  frame(a,'05   続きの一行  ·  物語の始まりを選ぶ',2)
  a.click('#apply');a.wait_for_selector('dialog',state='hidden')
  story=a.input_value('#composer textarea')
  a.click('#send');a.wait_for_selector('.bubble .roundCard')
  receive(b,'続きの一行')
  line=next(v for k,v in [('影','夕方、影は日焼けして帰ってきた。'),('手紙','封を開けると、今日の僕の返事が入っていた。'),('終電','車掌が「次は地球です」と笑った。')] if k in story)
  write(b,line,'05   B  ·  物語の続きを書く')
  a.get_by_text(line,exact=True).first.wait_for(timeout=30000)
  frame(a,'05   A  ·  二人で作った物語',3)
  assert not errors,errors
  enc=subprocess.Popen(['ffmpeg','-loglevel','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H+46}','-r','10','-i','-','-c:v','libx264','-threads','2','-preset','veryfast','-pix_fmt','yuv420p','-movflags','faststart',f'/tmp/live{W}.mp4'],stdin=subprocess.PIPE)
  last=None
  for data,label in shots:
   if last!=(data,label):
    im=Image.new('RGB',(W,H+46),'#27214b')
    im.paste(Image.open(io.BytesIO(base64.b64decode(data))),(0,46))
    ImageDraw.Draw(im).text((14,10),label,font=font,fill='white')
    buf=im.tobytes()
    last=(data,label)
   enc.stdin.write(buf)
  enc.stdin.close();assert enc.wait()==0
  for browser in browsers:browser.close()
  proc.terminate();print('PASS',W)
