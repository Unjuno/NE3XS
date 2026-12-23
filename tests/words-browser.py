import json,subprocess,os
from playwright.sync_api import sync_playwright
proc=subprocess.Popen(['node','tests/stdio.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
base="https://local.ne3xs.test/"
def route(r):
 req=r.request
 if not req.url.startswith(base):return r.abort()
 path=req.url[len(base):].split('?')[0] or "index.html"
 if path in ["index.html","style.css","ui.js","context.mjs"]:
  return r.fulfill(path="nexus/"+path,content_type={"js":"text/javascript","mjs":"text/javascript","css":"text/css","html":"text/html"}[path.split(".")[-1]])
 if not path.startswith("api/"):return r.abort()
 print(json.dumps(dict(url=req.url,method=req.method,headers=req.all_headers(),body=req.post_data)),file=proc.stdin,flush=True)
 res=json.loads(proc.stdout.readline())
 if res["status"]>=400: print(path,res["body"][:100])
 r.fulfill(**res)
with sync_playwright() as p:
 errors=[]
 def account(width):
  b=p.chromium.launch(executable_path=os.getenv("CHROME","/tmp/chromium"),args=["--no-sandbox","--disable-gpu","--no-zygote","--single-process"])
  c=b.new_context(viewport={'width':width,'height':840},locale="ja-JP")
  c.route("**/*",route)
  page=c.new_page()
  page.on("pageerror",lambda e: errors.append(str(e)))
  page.set_default_timeout(8000)
  s=c.new_cdp_session(page)
  s.send('WebAuthn.enable')
  s.send('WebAuthn.addVirtualAuthenticator',{'options':{'protocol':'ctap2','transport':'internal','hasResidentKey':True,'hasUserVerification':True,'isUserVerified':True,'automaticPresenceSimulation':True}})
  page.goto(base)
  page.wait_for_timeout(500)
  assert not errors,errors
  page.click('#account')
  page.check('#age')
  page.click('#apply')
  page.wait_for_selector('dialog',state='hidden')
  return page
 a=account(1280)
 d=account(390)
 other=account(390)
 other.click('nav [data-id=answer]')
 d.click('nav [data-id=answer]')
 d.wait_for_timeout(750)
 a.click('#playWords')
 a.click('#redeal')
 words=a.locator('#roundTiles span').all_text_contents()
 assert len(words)==3
 a.click('#apply')
 a.click('#boost')
 a.select_option('[name=boostGoal]','metered2')
 a.click('#apply')
 a.click('#send')
 a.click('#apply')
 a.wait_for_selector('.bubble .roundCard')
 d.reload()
 d.click('article [data-a=open]',timeout=15000)
 d.fill('#composer textarea','と'.join(words)+'が出会った。')
 assert '3/3' in d.inner_text('#composer .wordTrack')
 assert d.evaluate('document.documentElement.scrollWidth<=innerWidth')
 d.screenshot(path='/tmp/three31.png')
 d.click('#send')
 d.wait_for_selector('.wordScore')
 a.wait_for_selector('.wordScore',timeout=17000)
 assert '3 / 3' in a.inner_text('.wordScore')
 def balance(page):
  return page.evaluate("""async()=> (await (await fetch('/api/sync/events',{headers:{'X-NE3XS-Client':'1'}})).json()).balance""")
 assert balance(a)==20000000
 before=balance(other)
 other.reload()
 other.click('article [data-a=open]',timeout=16000)
 other.fill('#composer textarea','、'.join(words)+'の物語。')
 other.click('#send')
 other.wait_for_selector('.wordScore')
 assert balance(a)==19000000
 assert balance(other)==before+800000
 print("PASS free first, extra 1 EMP, share 0.8 EMP")
 other.context.browser.close()
 assert not errors,errors
 print("PASS 3 accounts 1280/390, game, receipt, score")
 a.context.browser.close(); d.context.browser.close()
proc.terminate()
