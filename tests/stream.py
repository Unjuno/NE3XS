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
  others=[page(i) for i in [1,2,3]]
  for p in others:register(p,'answer')
  msg='ひとりの休日、何をして過ごしますか？'
  a.fill('#composer textarea',msg);a.click('#send');a.wait_for_selector('.bubble')
  answers=['朝のうちにパン屋さんまで歩きます。焼きたてのクロワッサンを買って、川沿いのベンチで朝ごはん。これだけで、いい休日だったなと思えます。','本屋で、普段は絶対に行かない棚をひとつだけ見てみます。この前は鳥の図鑑を買って、帰り道からずっと上を向いて歩いてました。','行き先を決めずに、最初に来たバスに乗ります。\n\n窓から気になる風景が見えたら、次の停留所で降ります。小さな商店街だったり、静かな公園だったり。知らないところを歩くと、近所でも旅行した気分になれるんです。\n\n先週は古い映画館を見つけて、上映までの時間を隣の喫茶店で過ごしました。そこで食べたプリンがおいしくて、映画の内容よりよく覚えています。\n\n帰りは駅まで歩きながら、気に入った場所を一つだけ地図に残します。次に誰かと出かけるときのために。']
  for i,p in enumerate(others):
   p.wait_for_selector('#quick:visible',timeout=27000)
   assert msg in p.inner_text('#quickQuestion')
   p.fill('#quick textarea',answers[i]);p.click('#quick button[type=submit]')
   a.wait_for_selector(f'.answerStream article:nth-child({i+1})',timeout=25000)
   if i==0:
    a.wait_for_selector('.typingText',state='detached')
    a.locator('.replyText').evaluate('e=>getSelection().selectAllChildren(e)')
   if i==1:
    assert a.evaluate("getSelection().toString().startsWith('朝のうち')");a.evaluate('getSelection().removeAllRanges()')
  awaitText=a.wait_for_selector('.typingText',state='detached')
  assert a.locator('.replyText').all_text_contents()==answers
  assert a.locator(".answerStream [data-a=attach]").count()==0
  assert not a.locator('.humanMark,.response time').count() and 'Human #' not in a.inner_text('#feed')
  shot('top')
  touch=a.context.new_cdp_session(a) if W<500 else None
  def move(delta):
   if W<500:
    t=touch;start=650 if delta>0 else 240
    for j in range(17):
     t.send('Input.dispatchTouchEvent',dict(type='touchStart' if not j else 'touchMove',touchPoints=[dict(x=145,y=start-delta*j/16)]));a.wait_for_timeout(23)
    a.wait_for_timeout(160);t.send('Input.dispatchTouchEvent',dict(type='touchEnd',touchPoints=[]))
   else:
    a.mouse.move(680,490);a.mouse.wheel(0,delta)
   a.wait_for_timeout(400)
  move(300 if W<500 else 136)
  shot('scroll')
  assert a.eval_on_selector('#scroll','e=>e.scrollHeight<=e.clientHeight || e.scrollTop>0')
  move(360);shot('end')
  for _ in range(4):move(-355)
  assert a.eval_on_selector('#scroll','e=>e.scrollTop')<2
  assert a.locator('.replyText').all_text_contents()==answers
  print('PASS native scroll',W)
  assert not a.locator(".pager input,.peek").count()
  a.locator('.answerStream [data-a=tip]').nth(1).click()
  a.wait_for_function("document.querySelectorAll('.response')[1].innerText.includes('贈りました')")
  assert '贈りました' not in a.locator('.response').first.inner_text()
  print('PASS targeted tip',W)
  shot('tip')
  for action,n in [('report',0),('block',2)]:
   a.locator('.response [data-a=more]').nth(n).click()
   a.click('[data-a='+action+']')
   if action=='report':a.fill('[name=reason]','隔離環境の操作確認')
   shot(action)
   a.click('#apply');a.wait_for_selector('dialog',state='hidden')
   a.wait_for_timeout(500)
  print('targets',file=proc.stdin,flush=True)
  assert json.loads(proc.stdout.readline())==[[answers[1]],[answers[0]],[answers[2]]]
  print('PASS tip/report/block destinations')
  if not a.locator('.response').count():a.locator('[data-a=open]').first.evaluate('e=>e.click()')
  a.wait_for_function("document.querySelectorAll('.response').length===2")
  assert a.locator('.replyText').all_text_contents()==answers[:2]
  shot('filtered')
  for p in [a,*others]:
   p.click('#account');p.click('[data-a=erase]');p.click('#apply');p.wait_for_url('**/#deleted')
  print('PASS',W,errors);assert not errors
  proc.terminate()
