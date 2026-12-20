"""Local, isolated Chromium contexts. Transport is real WebRTC, signaling via test harness."""
import os
import stun_fixture
stun=stun_fixture.start()
from playwright.sync_api import sync_playwright
from pathlib import Path
with sync_playwright() as pw:
 def new():
  b=pw.chromium.launch(executable_path=os.getenv("CHROME","/tmp/chromium"),args=['--no-sandbox','--disable-gpu','--no-zygote','--single-process','--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns'])
  p=b.new_page()
  p.route('**/*',lambda r:r.fulfill(body=Path('nexus/media.mjs').read_text(),content_type='text/javascript') if r.request.url.endswith('.mjs') else r.fulfill(body='<html></html>',content_type='text/html'))
  p.goto('https://local.ne3xs.test/')
  p.evaluate("""async()=>{window.lib=await import('/media.mjs');window.pc=new RTCPeerConnection({iceServers:[{urls:'"""+stun+"""'}]});window.data=new Uint8Array(1048576).map((_,i)=>i%251);window.hash=await lib.digest(data);window.pkts=[]}""")
  return p
 a,b=new(),new()
 b.evaluate("""()=>{pc.ondatachannel=ev=>{let dc=ev.channel;dc.binaryType='arraybuffer';dc.onmessage=m=>pkts.push(m.data)}}""")
 a.evaluate("""async()=>{window.ch=pc.createDataChannel('test');await pc.setLocalDescription(await pc.createOffer())}""")
 def sdp(p):
  p.wait_for_function("pc.iceGatheringState==='complete'",timeout=15000)
  return p.evaluate("pc.localDescription.toJSON()")
 offer=sdp(a)
 b.evaluate("""async o=>{await pc.setRemoteDescription(o);await pc.setLocalDescription(await pc.createAnswer())}""",offer)
 a.evaluate('s=>pc.setRemoteDescription(s)',sdp(b))
 a.wait_for_function("ch.readyState==='open'",timeout=8000)
 a.evaluate("async()=>await lib.send(ch,data,'test',true)")
 b.wait_for_function('pkts.length===64',timeout=8000)
 assert b.evaluate("async()=> (await lib.receive(pkts,'test',hash,data.length,true)).length") == 1048576
 print("1 MiB, 64 frames, SHA-256 verified via Chromium RTCDataChannel")
