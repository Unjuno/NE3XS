from playwright.sync_api import sync_playwright
import os
from urllib.parse import urlsplit
origin=os.environ["NE3XS_TEST_ORIGIN"].rstrip("/")
host=urlsplit(origin)
if (host.scheme!="https" or not host.hostname or host.netloc!=host.hostname or host.query or host.fragment or host.path or
    os.getenv("NE3XS_CREATE_TEST_ACCOUNTS")!=host.hostname):
 raise SystemExit("Specify an isolated HTTPS test origin and repeat its hostname as NE3XS_CREATE_TEST_ACCOUNTS.")
with sync_playwright() as p:
 def account(width):
  b=p.chromium.launch(executable_path=os.environ.get('CHROME','/tmp/chromium'),args=['--no-sandbox','--disable-gpu'])
  c=b.new_context(viewport={'width':width,'height':850})

  page=c.new_page()
  page.set_default_timeout(100000)
  def log(r):
   if "/api/" in r.url:print(width,urlsplit(r.url).path,r.status,"set-cookie" in r.all_headers(),"cookie" in r.request.all_headers(),flush=True)
  page.on('response',log)
  page.on('pageerror',lambda e:print(e))
  s=c.new_cdp_session(page)
  s.send('WebAuthn.enable')
  s.send('WebAuthn.addVirtualAuthenticator',{'options':{'protocol':'ctap2','transport':'internal','hasResidentKey':True,'hasUserVerification':True,'isUserVerified':True,'automaticPresenceSimulation':True}})
  page.goto(origin+'/')
  page.wait_for_load_state('domcontentloaded')

  page.click('#account')
  page.check('#age')
  page.click('#apply')
  page.wait_for_selector('dialog',state='hidden')
  return page
 a=account(1360)
 b=account(390)
 def api(page,path='sync/events',body=None,status=200):
  res=page.evaluate("""async ([path,body])=>{
  const r=await fetch('/api/'+path,{method:body?'POST':'GET',headers:{'X-NE3XS-Client':'1','Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:body?JSON.stringify(body):undefined})
  return [r.status,await r.json()]
  }""",[path,body])
  assert res[0]==status,(path,res[0],res[1].get('error'))
  return res[1]
 def mode(page,role):
  api(page,'mode',dict(mode=role,lang=['ja'],tags='',cap=5))
 def wait_for_prompt(page,pid):
  for i in range(12):
   if any(x['id']==pid for x in api(page)['prompts']):return
   page.wait_for_timeout(3500)
  raise AssertionError('not dispatched')
 def question(text,bounty=0):
  return dict(body=text,lang='ja',context=[],tag='',kind='adaptive',n=3,priority=0,days=1,bounty=bounty)
 aa,bb=api(a)['balance'],api(b)['balance']
 print('grants',aa,bb)
 mode(b,'answer')
 first=api(a,'prompt',question('動作確認用・休日に読む本の選び方は？'))['id']
 wait_for_prompt(b,first)
 for i,body in enumerate(['図書館で普段読まないジャンルを選び、好きな作家の作品と一緒に借りてみます。'*5,'もう一つの案は最初の一章を試し読みすることです。']):
  if i:b.wait_for_timeout(5200)
  api(b,'reply',dict(p=first,body=body,ask=0))
 replies=[x for x in api(a)['replies'] if x['p']==first]
 assert len(replies)==2 and replies[0]['alias']==replies[1]['alias']
 rated=replies[-1]
 api(a,'rate',dict(r=rated['id'],q=5))
 earned=api(b)['balance']-bb
 print('mined',earned)
 assert earned>=5000000
 mode(a,'answer');mode(b,'ask')
 second=api(b,'prompt',question('動作確認用・図書館の活用方法は？',5))['id']
 wait_for_prompt(a,second)
 assert api(b)['reserved']==5000000
 api(a,'reply',dict(p=second,body='予約サービスを活用すると便利です。',ask=0))
 target=next(x for x in api(b)['replies'] if x['p']==second)
 api(b,'release',dict(r=target['id'],amount=5))
 assert api(a)['balance']==aa+5000000 and api(b)['reserved']==0
 print('PASS role reversal and 5 EMP release')
 mode(a,'ask')
 branch=api(a,'prompt',dict(question('動作確認用・続き'),parent=first,context=[rated['body']]))['id']
 a.reload();a.wait_for_selector('#hist button')
 assert any(x['parent']==first for x in api(a)['prompts'])
 assert a.evaluate("""async id=>await new Promise(resolve=>{let req=indexedDB.open("ne3xs_local_v1");req.onsuccess=()=>{let all=req.result.transaction("archive").objectStore("archive").getAll();all.onsuccess=()=>resolve(all.result.flat().find(x=>x.id===id)?.parent)}})""",branch)==first
 ref=dict(p=first,r=rated['id'])
 api(a,'block',ref)
 assert set(api(a,'blocks')['blocks'][0])=={'blockRef'}
 api(a,'report',dict(ref,reason='Synthetic acceptance check'))
 mode(b,'answer')
 blocked=api(a,'prompt',question('動作確認用・ブロック後の配信'))['id']
 for i in range(3):
  assert not any(x['id']==blocked for x in api(b)['prompts'])
  b.wait_for_timeout(8000)
 print('PASS IndexedDB parent, block and report')
 for page,pid in [(a,blocked),(a,branch),(a,first),(b,second)]:api(page,'close',dict(p=pid))
 for page in (a,b):mode(page,'idle');api(page,'logout',{})
