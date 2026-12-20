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
  assert page.locator('#hero').inner_text().strip()=='誰かに、聞いてみよう。'
  assert page.locator('#ideas, [data-a=idea]').count()==0
  assert page.locator('#composer textarea').is_visible() and page.locator('#how').is_visible()
  page.screenshot(path=f'/tmp/ux{width}.png')
  page.click('#how')
  assert page.locator('.demo, .steps, [data-a=contact]').count()==0
  assert page.locator('[data-a=terms]').count()==1
  page.click('#apply')
  assert page.get_attribute('#model [data-id=ask]','aria-pressed')=='true'
  assert not page.is_visible('aside') and page.locator('[data-a=mode]').count()==2
  page.click('#menu');assert page.is_visible('[name=theme]')
  assert page.is_visible('[name=shortcut]')==(width>760)
  page.click('#x')
  page.emulate_media(reduced_motion='no-preference')
  page.click('#account')
  page.check('#age')
  page.click('#apply')
  page.wait_for_selector('dialog',state='hidden')
  page.click('#account')
  # Hold a successful poll across logout to reproduce a slow response.
  page.evaluate('''async()=>{
    const original=window.fetch;
    let signal;
    const ready=new Promise(resolve=>signal=resolve);
    window.fetch=async (url,opts)=>{
      const response=await original(url,opts);
      if(String(url).startsWith('/api/sync/events')){
        window.fetch=original;
        await new Promise(resolve=>{window.releasePoll=resolve;signal()});
      }
      return response;
    };
    document.dispatchEvent(new Event("visibilitychange"));
    await ready;
  }''')
  page.click('[data-a=logout]')
  page.wait_for_selector('dialog',state='hidden')
  page.evaluate('window.releasePoll()')
  page.wait_for_timeout(120)
  page.click('#account')
  page.click('[data-a=login]')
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
 assert api(a)['balance']==api(b)['balance']==20000000
 a.click('#account')
 assert a.locator('[data-a=avatar],#photo').count()==0
 a.click('#x')
 assert 'icon' not in api(a)
 question=dict(body='One question',lang='ja',context=[],tag='',kind='adaptive',n=3,priority=1,days=1,bounty=5)
 api(a,'prompt',question,403)
 # Settings should not submit a question or silently apply a cleared fee.
 a.click('#options')
 assert a.locator('[name=n]').count()==0
 assert not a.locator('[name=kind],nav [data-id=idle]').count()
 assert not a.is_visible('[data-priority]')
 a.click('.extraDelivery summary')
 a.click('[data-priority="1"]')
 a.click('[data-day="1"]')
 assert '4 EMP' in a.inner_text('#price') and '期間' in a.inner_text('#costDetail')
 a.click('#options')
 assert a.inner_text('#price')=='4 EMP'
 a.click('[data-clear=priority]');a.click('[data-clear=days]')
 assert a.inner_text('#price')==''
 a.click('#settings')
 a.select_option('[name=shortcut]','mod')
 a.select_option('[name=locale]','en')
 a.click('#apply')
 assert a.inner_text('nav [data-id=ask]').strip()=='Ask'
 a.fill('textarea','draft')
 a.press('textarea','Enter')
 assert a.input_value('textarea')=='draft\n'
 a.fill('textarea','')
 a.click('#language')
 a.click('#options')
 assert a.is_visible('#composer #deliveryOptions') and not a.is_visible('dialog')
 a.select_option('[name=lang]','ko')
 a.click('#options')
 a.reload()
 a.wait_for_selector('#account:has-text("アカウント")')
 a.click('#options')
 assert a.input_value('[name=lang]')=='ko'
 a.select_option('[name=lang]','auto')
 a.click('#options')
 b.click('nav [data-id=answer]')
 b.click('[data-a=prefs]')
 b.uncheck('[name=accept][value=ja]')
 assert b.is_disabled('#apply')
 b.check('[name=accept][value=ja]')
 b.check('[name=accept][value=en]')
 assert not b.locator('[name=cap]').count()
 b.click('#apply')
 b.wait_for_selector('dialog',state='hidden')
 b.reload()
 b.click('[data-a=prefs]')
 assert b.is_checked('[value=en]') and not b.locator('[name=cap]').count()
 b.click('#x')
 print('PASS route preview, cancel, locale, shortcut and mobile availability persistence')
 a.click('#options')
 assert not a.is_visible('[data-priority]')
 a.click('.extraDelivery summary')
 a.click('[data-priority="1"]')
 a.click('#options')
 a.fill('textarea','How do I pick a book?')
 a.click('#send'); a.click('#apply')
 a.wait_for_selector('.bubble')
 assert a.evaluate("document.querySelector('#choices').hidden && !document.querySelector('#price').textContent")
 b.wait_for_selector('#feed h2'); b.reload()
 b.wait_for_selector('article',timeout=22000)
 b.click('article [data-a=open]')
 b.wait_for_selector('.bubble')
 assert 'icon' not in api(b)['prompts'][0]
 api(b,'avatar',dict(icon=5),404)
 b.click('#account');assert b.locator('[data-a=avatar]').count()==0
 b.click('#x')
 b.fill('textarea' ,'Read a chapter before committing to the whole book.')
 b.click('#send')
 b.wait_for_selector('.replyText')
 assert b.is_disabled('#send') and '秒' in b.inner_text('#price')
 a.wait_for_selector('article .showAll',timeout=18000)
 a.click('article .showAll')
 assert a.locator('.replyText').inner_text()=='Read a chapter before committing to the whole book.'
 print('PASS short guide, reduced motion and skip new reply')
 assert a.locator('article .star').count()==0
 a.screenshot(path='/tmp/convdesktop.png')
 a.set_viewport_size({'width':390,'height':844})
 a.screenshot(path='/tmp/convmobile.png')
 a.click('article [data-a=more]')
 assert a.locator('#fields [data-a=block]').count()==1 and a.locator('#fields [data-a=report]').count()==1
 a.click('#x')
 a.click('article [data-a=stars]')
 a.wait_for_selector('.ratingPick .star',timeout=10000)
 assert not a.is_visible('dialog:modal')
 assert a.locator('#apply').is_disabled()
 a.set_viewport_size({'width':1360,'height':850})
 a.click('[data-q="5"]')
 a.click('#apply')
 a.wait_for_selector('dialog',state='hidden')
 print('PASS two virtual passkeys, logout/login, ask -> answer -> rate')
 assert api(a)['balance']==18000000
 first=api(a)['prompts'][0]['id']
 b.wait_for_timeout(5200)
 api(b,'reply',dict(p=first,body='My second response in the same thread.',ask=0))
 answers=api(a)['replies']
 assert len(answers)==2 and answers[0]['alias']==answers[1]['alias']
 assert api(b)['balance']>20000000
 assert all('icon' not in v for v in answers)
 a.wait_for_selector('#order',timeout=16000)
 a.select_option('#order','who')
 a.locator('[data-a=follow]').first.click()
 assert 'ほかの人にも' in a.inner_text('#fields') and not a.locator('#fields select,#fields input').count()
 assert a.is_visible('#workspace #followBody') and not a.is_visible('dialog:modal')
 a.fill('#followBody','Which chapter should I start with?')
 a.click('#apply');a.wait_for_selector('dialog',state='hidden')
 a.wait_for_selector('.prior')
 b.click('.nextReply button',timeout=18000)
 b.wait_for_selector('.prior')
 assert 'Read a chapter' in b.locator('.prior').inner_text()
 b.fill('#composer textarea','Try the chapter on building a reading habit.')
 b.click('#send')
 a.wait_for_selector('.replyText',timeout=16000)
 assert '先ほどの回答者' in a.inner_text('article.response')
 assert 'Human #' not in a.inner_text('article.response')
 assert a.locator('article [data-a=tip]').count()==0
 a.click('article [data-a=more]');a.click('[data-a=tip]')
 assert a.locator('#apply').is_hidden() and '24時間' in a.inner_text('#fields')
 a.click('#x')
 assert 'reading habit' in a.locator('.replyText').text_content()
 assert api(a)['balance']==18000000
 print('PASS adaptive continuation across accounts, reply menu and optional rating')
 print('PASS profile removed from both roles and API')
 for page,mode in [(a,'answer'),(b,'ask')]:api(page,'mode',dict(mode=mode,lang=['ja'],tags='',cap=3))
 second=api(b,'prompt',question)['id']
 assert second in [x['id'] for x in api(a)['prompts']]
 api(a,'reply',dict(p=second,body='What about a library?',ask=0))
 target=next(x for x in api(b)['replies'] if x['p']==second)
 api(b,'release',dict(r=target['id'],amount=5))
 assert api(a)['balance']==23000000 and api(b)['reserved']==0
 api(a,'mode',dict(mode='ask',lang=['ja'],tags='',cap=3))
 branch=api(a,'prompt',dict(question,bounty=0,parent=first,context=[answers[0]['body']]))['id']
 a.reload();a.wait_for_selector('#hist button')
 assert any(x['parent']==first for x in api(a)['prompts'])
 assert a.evaluate('''async id=>await new Promise(resolve=>{let req=indexedDB.open("ne3xs_local_v1");req.onsuccess=()=>{let all=req.result.transaction("archive").objectStore("archive").getAll();all.onsuccess=()=>resolve(all.result.flat().find(x=>x.id===id)?.parent)}})''',branch)==first
 ref=dict(p=first,r=answers[0]['id'])
 api(a,'block',ref);assert len(api(a,'blocks')['blocks'])==1
 api(a,'report',dict(ref,reason='Test report'))
 api(b,'mode',dict(mode='answer',lang=['ja'],tags='',cap=3))
 assert all(x['mine'] for x in api(b)['prompts'])
 third=account(1024)
 assert api(third)['balance']==0
 assert not api(third)['prompts']
 third.wait_for_function("document.querySelector('#price').textContent.includes('無料')")
 third.click('#options');third.click('.extraDelivery summary');third.click('[data-priority="1"]')
 assert 'あと2 EMP' in third.inner_text('#costDetail')
 third.click('#options')
 assert api(b)['transferUnlocked']
 b.click('#menu')
 b.click('#wallet')
 assert '回答への評価報酬' in b.inner_text('#fields')
 b.click('#x')
 print('PASS follow-up label, locked tips, free tier, cost gap and reward history')
 print('Third passkey on same subnet receives zero EMP and no private prompts')
 print('PASS local role reversal, bounty, repeated replies, IndexedDB, block, report')
proc.terminate()
