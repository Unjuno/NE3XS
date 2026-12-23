from playwright.sync_api import sync_playwright
import json,os,subprocess,pathlib
network={}
devices={}
signals=[]
errors=[]
proc=subprocess.Popen(['node','tests/stdio.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
def route(r):
 req=r.request
 assert "data:image" not in (req.post_data or "")
 if req.url.startswith('https://local.ne3xs.test/'):
  path=req.url.split('test/')[1].split('?')[0]
  if path in ('','style.css','ui.js','context.mjs','links.mjs','recover.mjs','replica.mjs','socket.mjs'):
   return r.fulfill(path='nexus/'+(path or 'index.html'),content_type='text/javascript' if path.endswith('mjs') else None)
  if not path.startswith("api/"):return r.abort()
  print(json.dumps(dict(url=req.url,method=req.method,headers={**req.all_headers(),'cf-connecting-ip':network[req.frame.page]},body=req.post_data)),file=proc.stdin,flush=True)
  response=json.loads(proc.stdout.readline())
  print(req.url.split('test/')[-1],response['status'],flush=True)
  r.fulfill(**response)
 else:r.abort()
with sync_playwright() as p:
 def account(width):
  b=p.chromium.launch(executable_path=os.environ.get('CHROME','/tmp/chromium'),args=['--no-sandbox','--disable-gpu','--no-zygote','--single-process'])
  c=b.new_context(locale="ja-JP",is_mobile=width<500,has_touch=width<500,viewport={'width':width,'height':850})
  c.add_init_script('window.WebSocket=undefined')
  c.route('**/*',route)
  page=c.new_page();network[page]='192.0.2.'+str(1+len(network))
  page.set_default_timeout(5500)
  page.on('pageerror',lambda e:errors.append(str(e)))
  s=c.new_cdp_session(page)
  s.send('WebAuthn.enable')
  options={'options':{'protocol':'ctap2','transport':'internal','hasResidentKey':True,'hasUserVerification':True,'isUserVerified':True,'automaticPresenceSimulation':True}}
  first=s.send('WebAuthn.addVirtualAuthenticator',options)['authenticatorId']
  devices[page]=(s,first,options)
  page.expose_function('revocation',lambda rp,key:signals.append((rp,key)))
  page.add_init_script('''const notify=PublicKeyCredential.signalUnknownCredential;
  PublicKeyCredential.signalUnknownCredential=async function(o){
    await revocation(o.rpId,o.credentialId);
    if(notify)return notify.call(this,o);
  }''')
  page.goto('https://local.ne3xs.test/')
  page.wait_for_selector('#composer textarea',timeout=20000)
  page.click('#account')
  page.check('#age')
  page.click('#apply')
  page.wait_for_selector('#account[aria-label="アカウント"]',timeout=25000)
  page.set_default_timeout(22000)
  return page
 a=account(390)
 b=account(1280)
 questions=['雨の日に聴く音楽は？','最近読んだ本を教えて','朝は何を飲む？']
 answers=['ジャズ','銀河鉄道の夜','コーヒー']
 root='週末に何を持っていく？'
 a.fill('#composer textarea',root);a.click('#send');a.wait_for_selector('.bubble')
 for i,(text,reply) in enumerate(zip(questions,answers)):
  if i:b.click('#new')
  b.fill('#composer textarea',text);b.click('#send')
  b.locator('.bubble').filter(has_text=text).wait_for()
  a.locator('#quickQuestion').filter(has_text=text).wait_for()
  assert a.is_visible('#quick textarea') and a.inner_text('.bubble')==root
  assert not a.is_visible('dialog') and a.is_disabled('#quick button')
  a.fill('#quick textarea',reply)
  if os.getenv('UX_CAPTURE'):a.screenshot(path=f'/tmp/quick-{i}.png')
  assert a.evaluate('document.documentElement.scrollWidth<=innerWidth')
  if i==0:
   a.click('.offerSwitch');a.click('.offerSwitch')
   assert a.input_value('#quick textarea')==reply
  if i==2:
   a.eval_on_selector('#quick textarea','el=>el.setSelectionRange(1,2)')
   b.locator('#quickQuestion').filter(has_text=root).wait_for()
   b.fill('#quick textarea','水筒')
   b.press('#quick textarea','Enter')
   a.locator('.replyText').filter(has_text='水筒').wait_for()
   assert a.input_value('#quick textarea')==reply
   assert a.is_visible('#quick textarea') and a.inner_text('#quickQuestion')==text
   assert a.evaluate('document.activeElement===document.querySelector("#quick textarea")')
   assert a.eval_on_selector('#quick textarea','el=>[el.selectionStart,el.selectionEnd]')==[1,2]
   if os.getenv('UX_CAPTURE'):a.screenshot(path='/tmp/quick-overlap.png')
  a.click('#quick button')
  b.locator('.replyText').filter(has_text=reply).wait_for()
  assert a.get_attribute('#model [data-id=ask]','aria-pressed')=='true'
  print('PASS quick',i+1,flush=True)
 assert not a.is_visible('#quick')

 assert not errors,errors
 for page in (a,b):
  s,first,options=devices[page]
  page.click('#account')
  assert page.locator('[data-a=remove]').count()==0
  s.send('WebAuthn.removeVirtualAuthenticator',{'authenticatorId':first})
  s.send('WebAuthn.addVirtualAuthenticator',options)
  page.click('[data-a=add]')
  page.wait_for_selector('[data-a=remove]',timeout=12000)
  assert page.locator('[data-a=remove]').count()==2
  if page==a:
   target=page.locator('#fields .row').filter(has_not_text='この端末で使用').locator('[data-a=remove]')
   page.once('dialog',lambda dialog:dialog.dismiss())
   target.click()
   assert not signals and page.locator('[data-a=remove]').count()==2
   page.once('dialog',lambda dialog:dialog.accept())
   target.click()
   page.wait_for_selector('[data-a=remove]',state='detached')
   assert page.is_visible('[data-a=erase]') and page.is_visible('[data-a=add]')
   print('PASS individual removal')
  page.click('[data-a=erase]')
  assert not page.locator('[name=sure]').count()
  page.click('#apply')
  page.wait_for_url('**/#deleted')
 assert len(signals)==len(set(signals))==4 and all(rp=='local.ne3xs.test' for rp,_ in signals),len(signals)
 assert not errors,errors
 print('PASS four revocation signals')
 print('audit',file=proc.stdin,flush=True)
 assert json.loads(proc.stdout.readline())==[2,0,0,0]
 proc.terminate()
