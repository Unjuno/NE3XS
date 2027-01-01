"""Isolated HTTPS lab only. CDP swaps virtual authenticators after step-up."""
from playwright.sync_api import expect
from local_fetch import fetch_local

def verify(p, register, control, cdp, authenticator):
    p.set_default_timeout(15000)
    with p.expect_response("**/api/finish") as registration:
        register(p, True)
    account=registration.value.json()["starter"]["local"]
    p.click("#account")
    expect(p.locator('[data-a=remove]')).to_have_count(0)
    def token():
        return next(c['value'] for c in p.context.cookies([p.url]) if c['name']=='__Host-ne3xs')
    assert control("seed-key-test")
    assert control("audit")["sessions"]==2
    before = token()
    # Replace the simulated provider after the existing key signs, so the
    # browser can create a distinct credential on a second provider.
    swapped=[]
    def rotate(route):
        response=fetch_local(route)
        if response.ok and response.json().get('options'):
            cdp.send("WebAuthn.clearCredentials",{"authenticatorId":authenticator})
            swapped.append(True)
        route.fulfill(response=response)
    p.route("**/api/finish",rotate)
    p.click('[data-a=add]')
    expect(p.locator('[data-a=remove]')).to_have_count(2, timeout=15000)
    assert swapped==[True] and token()!=before
    p.unroute("**/api/finish",rotate)
    assert control("audit")["sessions"]==1
    assert control("seed-key-test")
    assert control("audit")["sessions"]==2
    current=token()
    old=p.locator('#fields .row').filter(has_not_text="この端末で使用")
    p.once("dialog",lambda d:d.accept())
    old.locator('[data-a=remove]').click()
    expect(p.locator('[data-a=remove]')).to_have_count(0,timeout=15000)
    assert token()!=current
    state=control("audit")
    assert state["keyCount"]==state["sessions"]==1
    assert state["segments"]==1
    p.evaluate("""async account=>{
      localStorage.setItem("replica:"+account,"on");
      const db=await new Promise(resolve=>{
        const req=indexedDB.open("ne3xs_emp_v1",1);
        req.onupgradeneeded=()=>req.result.createObjectStore("copies");
        req.onsuccess=()=>resolve(req.result);
      });
      const tx=db.transaction("copies","readwrite");
      tx.objectStore("copies").put("test",account);
      await new Promise(resolve=>tx.oncomplete=resolve);
      db.close();
    }""",account)
    p.click('[data-a=erase]')
    p.click("#apply")
    p.wait_for_selector("body.guest")
    state=control("audit")
    assert state["accounts"]==state["sessions"]==state["keyCount"]==state["segments"]==0
    assert p.evaluate("""account=>!localStorage.getItem("replica:"+account) && new Promise(resolve=>{
      const req=indexedDB.open("ne3xs_emp_v1",1);
      req.onsuccess=()=>{
        const row=req.result.transaction("copies").objectStore("copies").get(account);
        row.onsuccess=()=>resolve(row.result===undefined);
      };
    })""",account)
    print("PASS step-up, registration, removal, session rotation and closure")
