from playwright.sync_api import sync_playwright
import json,os,subprocess,pathlib
proc=subprocess.Popen(['node','tests/stdio.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
pairs={}
def route(r):
 req=r.request
 if req.url.startswith('https://ppng.io/'):
  pair=pairs.setdefault(req.url,{})
  pair[req.method]=r
  if len(pair)==2:
   data=pair['POST'].request.post_data_buffer
   assert data[:4] not in [b'RIFF',bytes.fromhex('89504e47')]
   for k in ['GET','POST']:pair[k].fulfill(status=200,headers={'Access-Control-Allow-Origin':'*'},body=data if k=='GET' else b'ok')
   del pairs[req.url]
  return
 assert "data:image" not in (req.post_data or "")
 if req.url.startswith('https://local.ne3xs.test/'):
  print(json.dumps(dict(url=req.url,method=req.method,headers=req.all_headers(),body=req.post_data)),file=proc.stdin,flush=True)
  response=json.loads(proc.stdout.readline())
  print(req.url.split('test/')[-1],response['status'],flush=True)
  r.fulfill(**response)
 else:r.abort()
with sync_playwright() as p:
 def account(width):
  b=p.chromium.launch(executable_path=os.environ.get('CHROME','/tmp/chromium'),args=['--no-sandbox','--disable-gpu','--no-zygote','--single-process','--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns'])
  c=b.new_context(viewport={'width':width,'height':850})
  c.route('**/*',route)
  page=c.new_page()
  page.set_default_timeout(9000)
  page.on('pageerror',lambda e:print(e))
  s=c.new_cdp_session(page)
  s.send('WebAuthn.enable')
  s.send('WebAuthn.addVirtualAuthenticator',{'options':{'protocol':'ctap2','transport':'internal','hasResidentKey':True,'hasUserVerification':True,'isUserVerified':True,'automaticPresenceSimulation':True}})
  page.goto('https://local.ne3xs.test/')
  page.wait_for_timeout(300)
  assert page.locator('#hero').inner_text().strip()=='誰かに、聞いてみよう。'
  assert page.locator('#ideas, [data-a=idea]').count()==0
  assert page.locator('#composer textarea').is_visible() and page.locator('#how').is_visible()


  page.click('#account');page.check('#age');page.click('#apply');page.wait_for_selector('dialog',state='hidden')
  return page
 import stun_fixture
 stun=stun_fixture.start()
 a,b=account(1360),account(390)

 import tempfile,wave,math,struct
 with tempfile.TemporaryDirectory() as work:
  imagePath=work+"/image.png"
  audioPath=work+"/tone.wav"
  a.screenshot(path=imagePath)
  with wave.open(audioPath,'wb') as wav:
   wav.setparams((1,2,44100,0,'NONE','NONE'))
   wav.writeframes(b''.join(struct.pack('<h',int(3000*math.sin(i*2*math.pi*523/44100))) for i in range(66150)))
  def pair():
   for page in [a,b]:
    page.evaluate("""()=>{const orig=URL.createObjectURL;window.clips=new Map;URL.createObjectURL=function(f){let u=orig.call(URL,f);clips.set(u,f);return u}}""")
   b.click('#menu');b.click('nav [data-id=answer]');b.wait_for_selector('#feed h2')
   a.click('#options');a.select_option('[name=lang]','other');a.fill('[name=code]','zxx');a.click('#options');assert a.inner_text('[data-clear=language]').startswith('zxx')
   b.click('[data-a=prefs]');b.click('.preferences summary');b.fill('[name=extra]','zxx');b.uncheck('[name=accept][value=ja]');b.click('#apply');b.wait_for_selector('dialog',state='hidden')
   a.fill('textarea','画像と音声の送受信確認');a.click('#send')
   card=b.locator('article.incoming').filter(has_text='画像と音声の送受信確認')
   card.wait_for(timeout=45000);card.locator('[data-a=open]').click()
   b.fill('textarea','受信準備ができました。');b.click('#send')
   a.wait_for_selector('.replyText',timeout=30000);b.wait_for_selector('.replyText')
  def connect(page):
   page.click('#apply')
   page.wait_for_selector('dialog',state='hidden',timeout=18000)
  def runfile(src,dst,path,kind):
   import hashlib
   src.click('article [data-a=more]' if src==a else '[data-a=more][data-id=""]')
   src.click('[data-a=attach]')
   src.set_input_files('[name=clip]',path)
   connect(src)
   dst.click('[data-a=receivePeer]',timeout=22000)
   connect(dst)
   dst.wait_for_selector('#peerPreview '+kind,timeout=54000)
   src.wait_for_selector('#peerPreview '+kind,timeout=12000)
   info=dst.locator('#peerPreview '+kind).evaluate("""async el=>{let buf=await clips.get(el.src).arrayBuffer();return [buf.byteLength,Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buf))).map(b=>b.toString(16).padStart(2,'0')).join(''),el.naturalWidth||el.duration]}""")
   f=open(path,'rb').read()
   if kind=='audio':
    dst.locator('#peerPreview audio').evaluate('async el=>{await el.play()}');dst.wait_for_timeout(400);assert dst.locator('#peerPreview audio').evaluate('el=>el.currentTime>0')
   assert info[:2]==[len(f),hashlib.sha256(f).hexdigest()] and info[2]>0,info
   print('PASS',kind,info,flush=True);src.wait_for_timeout(3000)
  def go():
   pair()
   runfile(a,b,imagePath,'img')
   runfile(b,a,audioPath,'audio')
  go()
proc.terminate()
