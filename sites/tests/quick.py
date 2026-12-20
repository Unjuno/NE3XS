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
  page.goto('https://local.ne3xs.test/')
  page.wait_for_timeout(300)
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
  a.screenshot(path=f'/tmp/q56-{i}.png')
  assert a.evaluate('document.documentElement.scrollWidth<=innerWidth')
  if i==0:
   a.click('.offerSwitch');a.click('.offerSwitch')
   assert a.input_value('#quick textarea')==reply
  if i==2:
   b.locator('#quickQuestion').filter(has_text=root).wait_for()
   b.fill('#quick textarea','水筒')
   b.press('#quick textarea','Enter')
   a.locator('.replyText').filter(has_text='水筒').wait_for()
   assert a.input_value('#quick textarea')==reply
   assert a.evaluate('document.activeElement===document.querySelector("#quick textarea")')
  a.click('#quick button')
  b.locator('.replyText').filter(has_text=reply).wait_for()
  assert a.get_attribute('#model [data-id=ask]','aria-pressed')=='true'
  print('PASS quick',i+1,flush=True)
 assert not a.is_visible('#quick')
