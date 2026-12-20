from playwright.sync_api import sync_playwright
import json,os,subprocess,pathlib
proc=subprocess.Popen(['node','tests/stdio.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
def route(r):
 req=r.request
 assert "data:image" not in (req.post_data or "")
 if req.url.startswith('https://local.ne3xs.test/'):
  print(json.dumps(dict(url=req.url,method=req.method,headers=req.all_headers(),body=req.post_data)),file=proc.stdin,flush=True)
  response=json.loads(proc.stdout.readline())
  print(req.url.split('test/')[-1],response['status'],flush=True)
  r.fulfill(**response)
 else:r.abort()
with sync_playwright() as p:
 def account(width):
  b=p.chromium.launch(executable_path=os.environ.get('CHROME','/tmp/chromium'),args=['--no-sandbox','--disable-gpu','--no-zygote','--single-process'])
  c=b.new_context(viewport={'width':width,'height':850})
  c.route('**/*',route)
  page=c.new_page()
  page.set_default_timeout(5500)
  page.on('pageerror',lambda e:print(e))
  s=c.new_cdp_session(page)
  s.send('WebAuthn.enable')
  s.send('WebAuthn.addVirtualAuthenticator',{'options':{'protocol':'ctap2','transport':'internal','hasResidentKey':True,'hasUserVerification':True,'isUserVerified':True,'automaticPresenceSimulation':True}})
  # A permanently connecting transport must not hold the first write.
  page.add_init_script("""window.WebSocket=class extends EventTarget{
   constructor(){super();this.readyState=0}
   addEventListener(type,...args){if(type==='open')window.waitedOnSocket=true;super.addEventListener(type,...args)}
   close(){this.readyState=3}
  }""")
  page.goto('https://local.ne3xs.test/')
  page.wait_for_timeout(300)
  page.set_default_timeout(25000)
  assert not page.locator('[data-id=idle]').count()
  assert not page.is_visible('#amount')
  return page
 a=account(390)
 for w,h in [(320,450),(375,550),(390,850)]:
  a.set_viewport_size(dict(width=w,height=h))
  a.fill('textarea','   ')
  assert a.is_disabled('#send')
  a.fill('textarea','海に何を持っていく？\n'*16)
  assert a.is_enabled('#send')
  assert a.evaluate("""() => {
    const box=document.querySelector('#send').getBoundingClientRect();
    return box.bottom <= document.querySelector('#scroll').getBoundingClientRect().bottom
      && box.width>=44 && document.documentElement.scrollWidth<=innerWidth;
  }""")
  a.click('#send')
  assert a.is_visible('#age') and a.is_visible('[data-a=login]')
  a.click('#x')
  assert a.input_value('textarea').startswith('海に')
 a.fill('textarea','')
 print("PASS small viewport, multiline compose, blank guard, draft-safe auth")
 b=account(1280)
 def call(page,path,body=None):
  return page.evaluate("""async ([p,b])=>{let r=await fetch('/api/'+p,{method:b?'POST':'GET',headers:{'Content-Type':'application/json','X-NE3XS-Client':'1','Idempotency-Key':crypto.randomUUID()},body:b?JSON.stringify(b):undefined});return [r.status,await r.json()]}""",[path,body])
 qa='海に何を持っていく？'
 qb='休日のおすすめの本は？'
 for page,text in [(a,qa),(b,qb)]:
  page.evaluate("""()=>{
    const send=window.fetch; window.apiCalls=[];
    window.fetch=async function(url,opts){window.apiCalls.push(url.split('?')[0]);return send(url,opts)}
  }""")
  page.fill('#composer textarea',text);page.click('#send')
  assert page.locator('#age').is_visible()
  page.click('#apply');assert page.is_visible('dialog')
  page.click('#x');assert page.input_value('#composer textarea')==text
  page.click('#send')
  page.click('[data-a=terms]');page.click('[data-a=join]')
  page.check('#age');page.click('#apply')
  page.locator('.bubble').filter(has_text=text).wait_for()
  assert not page.evaluate("!!window.waitedOnSocket")
  assert page.evaluate("apiCalls.slice(0,3)")==['/api/options','/api/finish','/api/prompt']
  assert len([q for q in call(page,'sync/events')[1]['prompts'] if q['mine']])==1
  assert call(page,'admin')[0]==404
  for path in ['contact','moderate','resolve','receipt']:
   assert call(page,path,{'removed':True})[0]==404
  assert call(page,'owner-reference')[0]==404
  assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
 print('PASS first send, consent, cancel, policy return, exactly once, no review or support')
 b.click('.solo [data-a=open]');b.fill('#composer textarea','大きめのレジャーシートを持っていきます');b.click('#send')
 a.wait_for_selector('.replyText')
 # Simulate an ambiguous receipt after commit. Same-mode navigation is local.
 a.click('#menu');a.click('#new')
 a.wait_for_selector('textarea:visible')
 a.evaluate("""()=>{
   const send=window.fetch;window.keys=[];
   window.fetch=async function(url,opts){
     const response=await send(url,opts);
     if(url==='/api/prompt'){
       window.keys.push(opts.headers['Idempotency-Key']);
       if(keys.length===1)throw new TypeError('lost receipt');
     }
     return response;
   };
 }""")
 again='配送確認が途中で切れたとき'
 a.fill('textarea',again);a.click('#send')
 a.locator('output').filter(has_text='送信を確認').wait_for()
 assert a.input_value('textarea')==again
 a.click('#send')
 a.locator('.bubble').filter(has_text=again).wait_for()
 assert a.evaluate('keys.length===2 && keys[0]===keys[1]')
 assert len([q for q in call(a,'sync/events')[1]['prompts'] if q['mine'] and q['body']==again])==1
 assert '/api/mode' not in a.evaluate("window.apiCalls")
 print('PASS first send in three requests, local reset and lost-receipt retry exactly once')
 b.click('#account');b.click('[data-a=erase]');b.check('[name=sure]');b.click('#apply');b.wait_for_url('**/#deleted')
 b.wait_for_timeout(500);assert call(b,'sync/events')[0]==401
 print('PASS reciprocal, verified erasure')
proc.terminate()
