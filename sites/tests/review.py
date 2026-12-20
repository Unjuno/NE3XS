from playwright.sync_api import sync_playwright
import json,os,subprocess,pathlib
proc=subprocess.Popen(['node','tests/review-worker.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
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
 def call(page,path,body=None):
  return page.evaluate("""async ([p,b])=>{let r=await fetch('/api/'+p,{method:b?'POST':'GET',headers:{'Content-Type':'application/json','X-NE3XS-Client':'1','Idempotency-Key':crypto.randomUUID()},body:b?JSON.stringify(b):undefined});return [r.status,await r.json()]}""",[path,body])
 assert call(a,'admin')[0]==403
 assert call(b,'admin')[0]==403
 assert call(b,'options',dict(kind='review',age=False))[0]==403
 assert call(a,'options',dict(kind='erase',age=False))[0]==403
 assert call(b,'bootstrap',dict(token='test'))[0]==404
 b.click('#account');b.click('[data-a=contact]');b.fill('[name=letter]','Could you help? <img>');b.click('#apply')
 b.wait_for_selector('[name=code]');code=b.input_value('[name=code]');b.click('#x')
 for page,question in [(a,"What should I read?"),(b,"Would you like a book recommendation?")]:
  page.fill('#composer textarea',question);page.click('#send');page.wait_for_selector('.bubble')
 b.click('.solo [data-a=open]');b.fill('#composer textarea','An interesting answer for a rainy afternoon');b.click('#send')
 a.wait_for_selector('.replyText')
 v=call(a,'sync/events')[1];r=next(x for x in v['replies'] if not x['mine'])
 assert call(a,'report',dict(p=r['p'],r=r['id'],reason='Test only'))[0]==200
 a.click('#account');a.click('[data-a=admin]');a.wait_for_selector('[data-a=dismiss]')
 assert a.locator('.case img').count()==0
 assert 'An interesting answer' in a.inner_text('#fields')
 assert 'What should I read?' not in a.inner_text('#fields')
 ticket=call(a,'admin')[1]['tickets'][0]['id']
 assert call(b,'resolve',dict(ticket=ticket,reply='No'))[0]==403
 a.on('dialog',lambda d:d.accept());a.click('[data-a=dismiss]');a.wait_for_selector('[data-a=dismiss]',state='detached')
 a.click('[data-a=resolve]');a.fill('[name=letter]','Thank you');a.click('#apply');a.wait_for_selector('[data-a=resolve]',state='detached')
 assert call(b,'receipt',dict(receipt=code))[1]['reply']=='Thank you'
 assert call(a,'admin')[1]=={'reports':[],'tickets':[]}
 print('PASS owner passkey, reports, ticket, role isolation')
 b.click('#account');b.click('[data-a=erase]');b.check('[name=sure]');b.click('#apply');b.wait_for_url('**/#deleted')
 b.wait_for_timeout(600)
 assert call(b,'sync/events')[0]==401
 assert not any(x['body']=='An interesting answer for a rainy afternoon' for x in call(a,'sync/events')[1]['replies'])
 print('PASS erasure')
