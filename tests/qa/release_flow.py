"""Functional smoke test of the locally compiled Worker in isolated browsers."""
import json
import time
from playwright.sync_api import expect


def verify(page, register, control, out, errs):
    a, b = [page(i, 1200, 800) for i in range(2)]
    received = [0, 0]
    latest = [None, None]

    def listen(ws, i):
        assert ws.url.startswith("wss://localhost:") or ws.url.startswith("wss://127.0.0.1:")

        latest[i] = ws

        def count(_):
            received[i] += 1
        ws.on("framereceived", count)

    for i, p in enumerate((a, b)):
        p.on("websocket", lambda ws, i=i: listen(ws, i))
        with p.expect_response("**/api/finish") as finish:
            register(p, i == 0)
        starter = finish.value.json()["starter"]
        assert starter["fee"] == starter["freeAt"] == 0 and starter["dailyFree"] is True
        expect(p.locator("body")).to_have_attribute("data-mode", "ask" if i == 0 else "answer")
    audit = control("audit")
    assert audit["accounts"] == audit["owners"] == audit["signedIn"] == 2, audit
    # Poll through Playwright without injecting an eval-based wait into
    # the CSP-protected document.
    def until(p, expression):
        for _ in range(120):
            if p.evaluate(expression):
                return
            p.wait_for_timeout(50)
        raise AssertionError(expression)

    # Closing the account sheet navigates back one same-document entry.
    # Wait for popstate before starting an unrelated reload.
    def settled(p):
        until(p, "!document.querySelector('dialog[open]') && !history.state?.ne3xsSheet")

    for p in (a, b):
        settled(p)
        p.click("#account")
        p.click('[data-a="logout"]')
        p.wait_for_selector("body.guest")
        settled(p)
        assert control("audit")["signedIn"] == 1
        p.click("#account")
        p.click('[data-a="login"]')
        p.wait_for_selector("body:not(.guest)")
        settled(p)
        assert control("audit")["signedIn"] == 2
        # Exercise both the first signed-in navigation and the cached module.
        for warm in (False, True):
            html = p.reload().text()
            assert ("cache.match(\"/client.js\")" in html) == warm
            p.wait_for_selector("body:not(.guest)")
            until(p, "document.cookie.includes('__Host-ne3xs-shell=')")
        assert p.evaluate('document.querySelector("script[type=module]").textContent.length > 0')
    expect(b.locator("body")).to_have_attribute("data-mode", "answer")
    # Use the actual client lifecycle. No QA header, simulated server cut or
    # direct client sync call. The new socket must also receive a frame.
    expect(a.locator("#price")).to_have_text("無料枠")
    expect(a.locator("#boost")).to_be_disabled()
    # An aria-disabled control can explain why without changing the quote.
    a.locator("#boost").evaluate("button=>button.click()")
    expect(a.locator("#boost")).to_have_attribute("aria-pressed", "false")
    expect(a.locator("#price")).to_have_text("無料枠")
    expect(a.locator("output")).to_contain_text("4 EMP")
    old = latest[1]
    assert old and not old.is_closed()
    b.context.set_offline(True)
    until(b, "!navigator.onLine")
    for _ in range(60):
        if old.is_closed():
            break
        b.wait_for_timeout(100)
    assert old.is_closed()
    prior = received[1]
    restoring = time.monotonic()
    b.context.set_offline(False)
    for _ in range(60):
        if latest[1] is not old and received[1] > prior:
            break
        b.wait_for_timeout(100)
    assert latest[1] is not old and not latest[1].is_closed() and received[1] > prior
    reconnect = round(1000*(time.monotonic()-restoring))
    question = "ひと息つきたい。"
    answer = "ちょっとお茶にしよう。"
    a.fill("#composer textarea", question)
    before = received.copy()
    start = time.monotonic()
    a.click("#send")
    expect(b.locator("#quickQuestion")).to_have_text(question, timeout=14000)
    expect(b.locator("#quick textarea")).to_have_attribute("aria-describedby","quickQuestion")
    expect(b.locator("#threadTray [data-kind=question]")).to_have_count(0)
    delivered = time.monotonic()
    b.fill("#quick textarea", answer)
    replying = time.monotonic()
    b.click("#quick button[type=submit]")
    expect(a.locator(".answerStream .replyText")).to_have_text(answer, timeout=14000)
    restored = time.monotonic()
    for _ in range(30):
        a.wait_for_timeout(200)
        audit = control("audit")
        if audit["rewards"]:
            break
    expect(a.locator(".answerStream [data-a=tip]")).to_have_count(1)
    assert a.locator(".answerStream [data-a=tip]").evaluate("el=>el.offsetHeight>=44 && el.offsetWidth>=44")
    expect(a.locator("[data-a=tip]")).to_contain_text("1 EMP")
    a.click("[data-a=tip]")
    expect(a.locator("#fields")).to_contain_text("残高不足")
    a.click("#x")
    settled(a)
    until(a, "history.state?.ne3xsThread === true")
    a.go_back()
    until(a, "!history.state?.ne3xsThread && document.body.classList.contains('home')")
    expect(a.locator("#earnRule")).to_contain_text("次回無料枠")
    expect(a.locator("#earnRule")).to_contain_text("残高3 EMP未満")
    a.click("#balance")
    expect(a.locator("#fields")).to_contain_text("無料枠は使用済み")
    expect(a.locator("#fields")).to_contain_text("次回は")
    a.click("#x")
    settled(a)
    # Real signed-in account with its free turn already consumed.
    a.set_viewport_size({"width":568,"height":320})
    a.wait_for_timeout(150)
    a.evaluate("document.querySelector('#scroll').scrollTop=0")
    a.mouse.move(12,170)
    a.mouse.wheel(0,1000)
    a.wait_for_timeout(150)
    assert a.locator("#earnRow button").evaluate("""e=>{const r=e.getBoundingClientRect(),s=document.querySelector('#scroll').getBoundingClientRect();
      return r.top>=s.top-1 && r.bottom<=s.bottom+1 && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}""")
    a.screenshot(path=str(out/"v122-shortfall.png"))
    print("PASS signed-in shortfall 568x320 reachable")
    print("Audit", audit, "received", received)
    assert audit["accounts"] == audit["owners"] == audit["signedIn"] == 2
    during = [end - begin for begin, end in zip(before, received)]
    assert all(during), (before, received)
    assert not errs, errs
    assert audit["prompts"] == audit["answers"] == 1
    assert audit["net"] == 0 and audit["low"] >= 0
    assert audit["rewards"] == audit["uniqueRewards"] == 1 and audit["wallets"] == 1000000
    report = dict(audit=audit, reconnectMs=reconnect, received=received, during=during, deliveryMs=round(1000*(delivered-start)),
                  replyToVisibleMs=round(1000*(restored-replying)), totalMs=round(1000*(restored-start)))
    (out / "report.json").write_text(json.dumps(report, indent=2))
