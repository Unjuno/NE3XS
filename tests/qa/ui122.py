"""v122 low-viewport and feedback browser regression (isolated DOM fixtures)."""
from pathlib import Path
import os
import json
from playwright.sync_api import sync_playwright

p = Path(__file__).with_name("reply_render.py")
exec(p.read_text().split("with sync_playwright() as playwright:")[0])
fixture122 = """
window.shortfall122=(english)=>{
  en=english;scope="fixture";mode="ask";active="";
  data={local:scope,mode,fee:3,balance:1e6,freeAt:serverSeconds()+86400,keys:["key1","key2"],history:[],prompts:[],replies:[]};
  cfg.priority=0;render();
};
window.feedback122=notice;
"""
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ["CHROME"])
    page,errors=load(browser,(root/"ui.js").read_text()+fixture122)
    assert page.locator("#guestPrice").is_visible()
    assert page.locator("#price").is_hidden()
    assert page.locator("#guestPrice").evaluate("e=>e.tagName==='SPAN' && e.tabIndex===-1")
    page.locator("#guestPrice").click()
    assert not page.locator("dialog").is_visible()
    page.locator("#account").click()
    consent=page.locator("label.consent")
    assert consent.bounding_box()["height"]>=44
    consent.locator("span").click()
    assert page.locator("#age").is_checked()
    page.locator("#x").click()
    for w,h in [(568,320),(844,390),(390,844),(320,568)]:
        for en in (False,True):
            page.set_viewport_size(dict(width=w,height=h))
            page.evaluate("shortfall122",en)
            page.evaluate("document.querySelector('#scroll').scrollTop=0")
            assert page.locator("#guestPrice").is_hidden()
            assert page.locator("#price").is_enabled()
            assert page.locator("#price").inner_text()=="3 EMP"
            assert "4 EMP" not in page.locator("#boost").inner_text()
            # Preserve the familiar right-aligned send target.
            assert page.locator("#send").evaluate("e=>e.parentNode.getBoundingClientRect().right-e.getBoundingClientRect().right<3")
            assert "4 EMP" in page.locator("#boostReason").inner_text()
            assert "3 EMP" in page.locator("#earnRule").inner_text()
            box=page.locator("#composer").bounding_box()
            note=page.locator("#note").bounding_box()
            if w==568:
                assert box["y"]+box["height"]<=note["y"]+1,(box,note)
            # Physically scroll the reader rather than assigning scrollTop.
            page.evaluate("feedback122('test status')")
            s=page.locator("#scroll").bounding_box()
            assert s["height"]>0
            page.mouse.move(s["x"]+5,s["y"]+s["height"]/2)
            page.mouse.wheel(0,1000)
            page.wait_for_timeout(200)
            earn=page.locator("#earnRow button")
            assert earn.evaluate("""e=>{const r=e.getBoundingClientRect(),s=document.querySelector('#scroll').getBoundingClientRect();
              return r.top>=s.top-1 && r.bottom<=s.bottom+1 && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"""),(w,h,en)
            print(w,h,en,"composer",box,"note",note,"wheel",page.locator("#scroll").evaluate("e=>e.scrollTop"))
            page.evaluate("document.querySelector('output').hidden=true")
    page.set_viewport_size(dict(width=390,height=844))
    page.locator("#account").click()
    for action in ("add","remove","logout","erase"):
        for item in page.locator(f'#fields [data-a="{action}"]').all():
            box=item.bounding_box()
            assert box["height"]>=44 and box["width"]>=44,(action,box)
    page.locator("#x").click()
    page.evaluate("""()=>{feedback122("first","",true);feedback122("second","",true);
      feedback122("x".repeat(639),"",true);feedback122("extra","",true)}""")
    assert "1 more important notices" in page.locator("output").inner_text()
    assert not errors,errors
    browser.close()
    print("PASS v122 guest label, consent, compact price, physical wheel, account targets, important overflow")
