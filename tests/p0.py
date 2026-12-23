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
   if path=='ui.js':
    return r.fulfill(body=pathlib.Path('nexus/ui.js').read_text()+'\nwindow.testRender=render;window.testInbox=()=>data.prompts.filter(p=>!p.mine).map(p=>p.body);',content_type='text/javascript')
   if not path.startswith('api/'):
    if path in ['','style.css','ui.js','context.mjs','links.mjs','recover.mjs','replica.mjs','socket.mjs']:
     return r.fulfill(path='nexus/'+(path or 'index.html'),content_type='text/javascript' if path.endswith('mjs') else None)
    return r.abort()
   print(json.dumps(dict(url=req.url,headers={**req.all_headers(),"cf-connecting-ip":nets[req.frame.page]},method=req.method,body=req.post_data)),file=proc.stdin,flush=True)
   v=json.loads(proc.stdout.readline())
   if req.method=='POST' or v['status']!=200:print(path,v['status'],flush=True)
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
   p.goto(url);p.wait_for_selector('#firstLook')
   return p
  def frame(p,label,*args):print(label,flush=True);p.wait_for_timeout(150)
  def register(p,mode):
   p.click('#model [data-id=answer]' if mode=='answer' else '#account')
   p.check('#age');p.click('#apply');p.wait_for_selector('dialog',state='hidden');p.wait_for_selector('body:not(.guest)')
  def write(p,msg,label):
   for i in [len(msg)]:
    p.fill('#composer textarea',msg[:i+3]);frame(p,label,0.3)
   p.click('#send')
  def receive(p,question):
   for _ in range(4):
    p.wait_for_selector('article [data-a=open]',timeout=32000)
    card=p.locator('article[data-card]').first
    if question in card.inner_text():break
    prior=card.get_attribute('data-card')
    skip=p.locator(f'article[data-card="{prior}"] [data-a=skip]')
    print("skip",card.inner_text()[:70])
    skip.click(timeout=2500)
    skip.wait_for(state='detached',timeout=12000)
   assert question in p.inner_text('article')
   p.click('article [data-a=open]');p.wait_for_selector('.bubble')
  a=page(0)
  assert a.locator("#model button").all_text_contents()==["聞く","答える"]
  assert a.inner_text("#games")=="遊ぶ"
  assert a.evaluate('getComputedStyle(document.body).colorScheme')=='light'
  for target,phrase in [("terms","1 EMP"),("privacy","150問")]:
   a.evaluate("key=>location.hash=key",target);a.wait_for_selector("dialog[open] .legal")
   assert phrase in a.inner_text(".legal")
   assert a.eval_on_selector("#fields","el=>el.scrollWidth<=el.clientWidth+1")
   a.click("#x");a.wait_for_selector("dialog",state="hidden")
  if os.getenv('UX_CAPTURE'):a.wait_for_timeout(500);a.screenshot(path=f'/tmp/home{W}.png')
  frame(a,'01   初めての NE3XS  ·  質問と回答の例',3)
  assert a.locator('#model button').count()==2
  for i in range(3):
   a.click('#games');a.click(f'[data-game="{i}"]');a.wait_for_selector('#roundTiles');a.click('#apply')
   assert '✦' in a.input_value('#composer textarea')
   a.fill('#composer textarea','')
  a.click('#games');a.click('#suggest');assert a.input_value('#composer textarea')
  a.fill('#composer textarea','')
  line=a.locator('#composer textarea')
  line.fill("下書き")
  for lang in ("en","ja"):
   a.click("#language")
   assert a.get_attribute("html","lang")==lang and line.input_value()=="下書き"
   assert not a.is_visible('dialog')
  line.fill("")
  print("PASS header language and draft",W)
  y=line.bounding_box()['y']
  a.click("#firstLook summary")
  assert abs(line.bounding_box()['y']-y)<1
  a.click('#anotherSample');frame(a,'01   例を切り替える',2)
  a.click('#trySample');q=a.input_value('#composer textarea')
  assert q=='月にひとつ持っていくなら？'
  assert abs(line.bounding_box()['y']-y)<1 and line.evaluate('el=>document.activeElement===el')
  print('PASS composer anchor',W)
  frame(a,'02   例を使って質問  ·  送信前に編集できます',2)
  a.click('#send');a.wait_for_selector('#age');frame(a,'02   初回登録  ·  パスキーを使う',2)
  a.click('dialog [data-a=terms]');a.wait_for_selector('.legal')
  a.click('dialog [data-a=privacy]');a.click('#x')
  a.wait_for_selector('#age')
  assert not a.is_checked('#age') and line.input_value()==q
  assert a.is_visible('dialog[open] #apply')
  print('PASS consent return',W)
  b=page(1);register(b,'answer')
  c=page(2);register(c,'answer')
  a.check('#age');frame(a,'02   テスト用パスキーで登録して送信')
  a.click('#apply');a.wait_for_selector('body:not(.guest)');a.wait_for_selector('.bubble')
  frame(a,'03   A  ·  月に何を持っていく？')
  for p,text,name in [(b,'紙飛行機。月でも飛ぶのか試したい。','B'),(c,'地球の海の音を録音したプレーヤー。','C')]:
   receive(p,q);write(p,text,'03   '+name+'  ·  別のアカウントから回答')
   if p==c:
    a.wait_for_selector(".answerStream article:nth-child(2)",timeout=35000)
    assert a.evaluate('''()=>{
      const n=document.querySelector('.replyText'),sel=getSelection();
      const ok=sel.toString().startsWith('紙飛行機') && n.contains(sel.anchorNode);
      sel.removeAllRanges();return ok;
    }''')
    assert abs(a.locator('.replyText').first.bounding_box()['width']-widthBefore)<1
    print("PASS arrival preserves selected text",W)
    a.mouse.move(W*.65,600);a.mouse.wheel(0,120)
   a.get_by_text(text,exact=True).first.wait_for(timeout=35000)
   frame(a,'03   A  ·  '+('最初の回答が到着' if p==b else '同じ問いに、違う視点が届く'),2.4)
   if p==b:
    a.wait_for_selector(".typingText",state="detached")
    widthBefore=a.locator('.replyText').first.bounding_box()['width']
    a.eval_on_selector('.replyText','el=>getSelection().selectAllChildren(el)')
  assert a.locator(".replyText").count()==2 and not a.locator("[data-a=like],[data-a=follow]").count()
  assert a.locator("#feed button[data-a=back]").is_visible()==(W<=760)
  assert "紙飛行機" in a.locator(".replyText").first.inner_text()
  assert "プレーヤー" in a.locator(".replyText").last.inner_text()
  assert a.locator('.pager input').is_hidden()
  print("PASS both short answers fit without paging",W)
  assert a.evaluate('''()=>{
    const n=document.querySelector('.replyText'),h=document.querySelector('#hist button');
    const sel=getSelection();sel.selectAllChildren(n);
    const text=sel.toString();
    for(let i=0;i<20;i++)window.testRender();
    const ok=n.isConnected && h.isConnected && text.length && sel.toString()===text;
    sel.removeAllRanges();
    return ok;
  }''')
  print('PASS selection and stable history',W)
  a.eval_on_selector('.replyText','el=>{el.textContent=el.textContent.repeat(150)}')
  a.mouse.move(W*.65,430);a.mouse.wheel(0,380);a.wait_for_timeout(280)
  assert a.eval_on_selector('#scroll','el=>el.scrollTop>0') and a.inner_text('.pager span').startswith('1')
  print('PASS long answer scroll')
  a.eval_on_selector('#scroll','el=>el.scrollTop=el.scrollHeight')
  a.mouse.wheel(0,120);a.wait_for_timeout(250)
  assert a.inner_text('.pager span').startswith('2')
  a.mouse.wheel(0,-120);a.wait_for_timeout(320);assert a.inner_text('.pager span').startswith('1')
  a.click(".response [data-a=tip]");a.wait_for_selector(".response .actions small",timeout=10000)
  assert "贈りました" in a.inner_text(".response .actions")
  assert not a.evaluate("location.hash");a.reload();a.wait_for_selector("#hist button",state="attached")
  if W<760:a.click("#menu")
  a.locator("#hist button").filter(has_text=q).first.click()
  a.wait_for_selector(".response .actions small");assert "贈りました" in a.inner_text(".response .actions")
  assert not a.locator(".response").first.locator("[data-a=tip]").count()
  assert a.locator(".response").last.locator("[data-a=tip]").count()==1
  assert not a.locator('.score').count()
  for p in [b,c]:p.click('#model [data-id=ask]');p.wait_for_selector('[data-id=ask][aria-pressed=true]')
  d=page(3);register(d,'ask')
  d.fill('#composer textarea','下書き')
  d.evaluate('''()=>{
    const original = window.fetch;
    window.fetch=(url,...rest)=>{
      if(!String(url).endsWith('/mode')) return original(url,...rest);
      window.fetch=original;
      return new Promise(resolve=>window.rejectMode=()=>resolve(new Response('{"error":"REJECTED"}',{status:503})));
    }
  }''')
  d.click('#model [data-id=answer]')
  d.wait_for_function('!!window.rejectMode')
  assert d.is_visible('#feed.inbox') and d.get_attribute('#model','aria-busy')=='true'
  d.evaluate('window.rejectMode()')
  d.wait_for_selector('#model:not([aria-busy])')
  assert d.is_visible('#composer') and d.input_value('#composer textarea')=='下書き'
  d.fill('#composer textarea','')
  print("PASS immediate switch and rollback",W)
  a.click('#model [data-id=answer]');a.wait_for_selector('#feed h2')
  if W<760:d.click('#menu')
  d.click('#settings');d.wait_for_selector('[name=locale]');assert not d.locator('[name=theme]').count()
  d.select_option('[name=locale]','en')
  assert d.inner_text('#sheetTitle')=='Settings' and d.inner_text('#apply')=='Done'
  d.select_option('[name=locale]','ja')
  assert d.inner_text('#sheetTitle')=='設定'
  print('PASS live locale',W)
  d.click('[data-a=prefs]');d.wait_for_selector('[name=accept]');d.click('#apply');d.wait_for_selector('dialog',state='hidden')
  if d.is_visible('#hide') and W<760:d.click('#hide')
  d.click('#boost');assert d.get_attribute('#boost','aria-pressed')=='true'
  d.fill('#composer textarea','短い質問');d.click('#send');d.wait_for_selector('dialog[open]')
  assert 'EMP' in d.inner_text('dialog')
  d.click('#x')
  d.click('#boost');assert d.get_attribute('#boost','aria-pressed')=='false'
  d.click('#balance');d.wait_for_selector('dialog[open]');d.click('#x')
  q2='気分を変えたい朝、何をする？'
  d.fill('#composer textarea',q2);d.click('#send');d.wait_for_selector('.bubble')
  a.wait_for_selector('article [data-a=open]',timeout=30000)
  assert a.inner_text('#feed').count("届いた質問")==1
  if os.getenv('UX_CAPTURE'):a.screenshot(path=f'/tmp/inbox{W}.png')
  frame(a,'04   A  ·  回答に切り替え、D の質問を受信')
  receive(a,q2)
  reply='ひと駅だけ歩いて、パン屋さんに寄ります。'
  write(a,reply,'04   A  ·  今度は自分が答える')
  d.get_by_text(reply,exact=True).first.wait_for(timeout=35000)
  frame(d,'04   D  ·  A の回答を受信')
  b.click('#model [data-id=answer]');b.wait_for_selector('#feed h2')
  b.locator('article[data-card]').filter(has_text=q2).wait_for(timeout=24000)
  pinned=b.locator('article[data-card]').get_attribute("data-card")
  a.click("#model [data-id=ask]");a.wait_for_selector("#games");a.click('#games');a.wait_for_selector('[data-game]');frame(a,'05   A  ·  遊ぶからゲームを選択',2)
  a.click('[data-game="2"]');a.wait_for_selector('#roundTiles')
  frame(a,'05   続きの一行  ·  物語の始まりを選ぶ',2)
  a.click('#apply');a.wait_for_selector('dialog',state='hidden')
  story=a.input_value('#composer textarea')
  a.click('#send');a.wait_for_selector('.bubble .roundCard')
  for retry in range(120):
   if story in b.evaluate('window.testInbox()'):break
   b.wait_for_timeout(150)
  assert story in b.evaluate('window.testInbox()')
  assert b.locator('article[data-card]').get_attribute('data-card')==pinned
  print('PASS new arrival keeps previous skip target',W)
  receive(b,'続きの一行')
  line=next(v for k,v in [('影','夕方、影は日焼けして帰ってきた。'),('手紙','封を開けると、今日の僕の返事が入っていた。'),('終電','車掌が「次は地球です」と笑った。')] if k in story)
  write(b,line,'05   B  ·  物語の続きを書く')
  a.get_by_text(line,exact=True).first.wait_for(timeout=30000)
  frame(a,'05   A  ·  二人で作った物語',3)
  for p in [a,b,c,d]:
   p.click('#account');p.click('[data-a=erase]');p.click('#apply')
   p.wait_for_url('**/#deleted');p.wait_for_selector('body.guest')
   print('deleted')
  print('audit',file=proc.stdin,flush=True)
  state=json.loads(proc.stdout.readline())
  print(state,errors)
  assert state==[4,0,0,0] and not errors
  for b in browsers:b.close()
  proc.terminate()
