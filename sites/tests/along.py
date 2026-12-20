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
 for pg in (a,b):
  pg.click('#model')
  assert pg.locator('dialog:modal').count()==0
  pg.click('.switcher [data-id=answer]')
  pg.wait_for_selector('nav .active[data-id=answer]',state='attached')
  pg.click('#model');pg.click('.switcher [data-id=ask]')
  pg.wait_for_selector('#composer textarea:visible')
  pg.click('#amount')
  assert pg.locator('dialog:modal').count()==0 and pg.locator('[data-emp]').count()==4
  pg.click('[data-emp="0"]');pg.wait_for_selector('dialog',state='hidden')
 print("PASS compact mode switching and reward selection")
 qa='週末にひとりで海へ行きます。何を持っていけばいい？'
 qb='雨の日に読みたくなる本を一冊教えてください。'
 ra='砂浜に座って本を読むなら、軽いレジャーシートが便利です。'
 rb='静かな雨の日なら、短編を少しずつ読むのがおすすめです。'
 for page,text in [(a,qa),(b,qb)]:
  page.fill('textarea',text);page.click('#send');page.wait_for_selector('.bubble')
 for page,text in [(a,qb),(b,qa)]:
  page.locator('.solo').filter(has_text=text).wait_for()
  assert page.locator('article.solo').count()==1
  page.click('.offerSwitch')
  assert page.locator('article.solo').count()==0 and page.get_attribute('.offerSwitch','aria-checked')=='false'
  page.click('.offerSwitch')
  page.wait_for_selector('article.solo')
  assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
  page.screenshot(path='/tmp/along'+str(page.viewport_size["width"])+'.png')
  page.click('article.solo [data-a=open]')
  page.locator('.bubble').filter(has_text=text).wait_for()
 a.fill('textarea',rb)
 b.fill('textarea',ra);b.click('#send')
 b.locator('.bubble').filter(has_text=qb).wait_for()
 a.locator('[data-a=return]').filter(has_text='回答を見る').wait_for()
 assert a.input_value('textarea')==rb
 a.screenshot(path='/tmp/along_draft.png')
 a.click('[data-a=return]')
 a.locator('.replyText').filter(has_text=ra).wait_for()
 a.click('article.solo [data-a=open]')
 assert a.input_value('textarea')==rb
 a.click('#send')
 a.locator('.bubble').filter(has_text=qa).wait_for()
 b.locator('.replyText').filter(has_text=rb).wait_for()
 assert a.locator('.solo').count()==0
 assert b.locator('.solo').count()==0
 print('PASS real browser reciprocal questions, arrival inside editor, resume draft, reply, return',flush=True)
 a.click('.actions [data-a=context]')
 assert a.is_visible('#composer') and a.locator('dialog:modal').count()==0
 a.click('.actions [data-a=context]')
 assert not a.is_visible('#composer')
 b.click('#settings')
 b.select_option('[name=offers]','off');b.click('#x')
 b.click('#new')
 b.wait_for_selector('textarea:visible')
 b.fill('textarea','Opted out');b.click('#send');b.locator('.bubble').filter(has_text='Opted out').wait_for()
 assert b.evaluate("Object.keys(localStorage).some(k=>k.startsWith('whileWaiting:')&&localStorage[k]==='off')")
 print('PASS opt-out preference',flush=True)
 a.click('#menu');a.click('#new');a.wait_for_selector('textarea:visible')
 a.fill('textarea','自分の質問を残したまま、別の質問を確認したい');a.click('#send')
 a.wait_for_selector('article.solo')
 assert b.locator('article.solo').count()==0
 a.locator('article.solo').evaluate("""card=>{
  const fire=(type,x)=>{const t=new Touch({identifier:3,target:card,clientX:x,clientY:100})
    card.dispatchEvent(new TouchEvent(type,{bubbles:true,touches:type==='touchend'?[]:[t],changedTouches:[t]}))}
  fire('touchstart',260);fire('touchend',75)
 }""")
 a.wait_for_selector('article.solo',state='detached')
 assert '自分の質問を残したまま' in a.inner_text('.bubble')
 b.click('#settings');b.select_option('[name=offers]','on');b.click('#apply')
 b.wait_for_selector('.solo')
 b.click('#new');b.wait_for_selector('textarea:visible')
 b.fill('textarea','二つ目の質問');b.click('#send')
 a.locator('.solo').filter(has_text='二つ目の質問').wait_for()
 b.locator('.solo [data-a=open]').click()
 b.fill('textarea',ra);b.click('#send')
 a.locator('.replyText').filter(has_text=ra).wait_for()
 assert a.locator('.solo').count()==1 and '二つ目の質問' in a.inner_text('.solo')
 print('PASS swipe skips only invitation, opt-out enforced, visible offer survives incoming answer')
