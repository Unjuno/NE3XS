"""Replay the first-visit question flow using only the local four-browser lab."""
import json
import time
from playwright.sync_api import expect


def exercise(page, control, out, desktop):
    # Start three new responders before the guest arrives. Never seed a question,
    # authenticate through an API shortcut, or pay an artificial reward.
    responders = [page(i, 390, 844) for i in (1, 2, 3)]
    for p in responders:
        p.tap("#model [data-id=answer]")
        p.tap("#age")
        p.tap("#apply")
        p.wait_for_selector("body:not(.guest)[data-mode=answer]")
    initial = control("audit")
    assert initial["accounts"] == 3 and not initial["prompts"]

    if desktop:
        a = page(0, 1280, 800)
        question = "明日の朝、早起きできたら何をしよう？"
        replies = ["少し遠くのパン屋さんまで散歩する。", "近所の公園でコーヒーを飲みたい。",
                   "朝の光で、読みかけの本を少しだけ。"]
    else:
        a = page(0, 390, 844)
        question = "雨の日の休日、どう過ごすのがおすすめ？"
        replies = ["窓を少し開けて、雨音を聞きながら読書。", "映画を一本選んで、家を小さな映画館にする。",
                   "温かいスープをゆっくり作ってみて。"]

    def press(p, selector):
        if p.viewport_size["width"] >= 760:
            p.click(selector)
        else:
            p.tap(selector)

    def type_text(p, selector, text):
        press(p, selector)
        p.wait_for_timeout(240)
        for char in text:
            p.keyboard.insert_text(char)
            p.wait_for_timeout(84 if char not in "、。" else 155)

    def capture(name):
        assert a.evaluate("document.documentElement.scrollWidth <= innerWidth")
        a.screenshot(path=str(out / (name + ".png")))

    wait = a.wait_for_timeout
    expect(a.locator("#passkeyNote")).to_be_in_viewport()
    expect(a.locator("#passkeyNote")).to_contain_text("パスキー")
    wait(1350)
    capture("01-start")
    type_text(a, "#composer textarea", question)
    wait(660)
    capture("02-draft")
    press(a, "#send")
    expect(a.locator("#apply")).to_be_disabled()
    wait(1750)
    capture("03-join")
    press(a, "#age")
    wait(900)
    expect(a.locator("#apply")).to_be_enabled()
    capture("04-ready")
    posted = time.monotonic()
    press(a, "#apply")
    expect(a.locator(".bubble")).to_contain_text(question)
    status = a.locator(".questionProgress strong")
    expect(status).to_have_text("送信済み")
    expect(a.locator("#passkeyNote")).not_to_be_visible()
    end = a.locator(".questionProgress time")
    expect(end).to_contain_text("まで受付")
    assert end.evaluate("e=>Date.parse(e.dateTime)>Date.now()")
    expect(a.locator(".offerSwitch")).to_contain_text("表示")
    expect(a.locator("#waitHint")).to_contain_text("左上" if not desktop else "最近の質問")
    wait(450)
    capture("05-waiting")
    original = a.locator(".bubble").bounding_box()
    switch = a.locator(".offerSwitch")
    target = switch.bounding_box()
    assert target and switch.get_attribute("aria-checked") == "true"
    for p in responders:
        expect(p.locator("#quickQuestion")).to_contain_text(question, timeout=14000)
    assert sorted(control("status")) == [0, 1, 2, 3]
    wait(1150)
    arrivals = []
    for i, (p, body) in enumerate(zip(responders, replies), 1):
        type_text(p, "#quick textarea", body)
        p.wait_for_timeout(440)
        start = time.monotonic()
        press(p, "#quick button[type=submit]")
        received = a.locator(".answerStream article .replyText").filter(has_text=body)
        received.wait_for(timeout=12000)
        now = time.monotonic()
        arrivals.append(dict(answer=i, since_post=round(now-posted, 3),
                             since_reply_click=round(now-start, 3)))
        expect(status).to_have_text(f"回答 {i}件")
        expect(a.locator(".answerStream article")).to_have_count(i)
        expect(received).to_be_in_viewport()
        assert a.locator(".bubble").bounding_box() == original
        assert switch.bounding_box() == target, "Reply displaced the offer switch"
        assert a.locator("#threadTray button").count() == 0
        # Only the suffix is visually hidden. The complete text is always
        # available to screen readers, and the card never changes its size.
        pos = """e=>[...(CSS.highlights.get('reply-suffix')||[])]
            .find(r=>r.startContainer===e.firstChild)?.startOffset ?? e.firstChild.length"""
        at = received.evaluate(pos)
        assert 0 < at < len(body), (i, at)
        wait(230)
        next_pos = received.evaluate(pos)
        assert at < next_pos <= len(body), (i, at, next_pos)
        arrivals[-1]["revealed"] = [at, next_pos, len(body)]
        capture(f"0{5+i}-typing")
        wait(760)
        assert received.evaluate(pos) == len(body)
        capture(f"0{5+i}-received")
        wait(630)
    wait(1900)
    expect(a.locator(".moreWaiting")).to_contain_text("左上" if not desktop else "最近の質問")
    assert a.locator(".answerStream .replyText").all_inner_texts() == replies
    assert a.locator("#scroll").evaluate("el=>el.scrollTop") == 0
    capture("09-complete")
    # Hit the coordinates measured before the first reply, then return to
    # the same question via history and check that all answers survive.
    toggle = a.mouse.click if desktop else a.touchscreen.tap
    for state in ("false", "true"):
        toggle(target["x"] + 12, target["y"] + target["height"] / 2)
        expect(switch).to_have_attribute("aria-checked", state)
        wait(1150)
    if not desktop:
        press(a, "#menu")
    press(a, "#new")
    expect(a.locator("#composer textarea")).to_be_visible()
    expect(a.locator("output")).not_to_be_visible()
    wait(1050)
    if not desktop:
        press(a, "#menu")
        wait(650)
    press(a, "#hist [data-a=open]")
    expect(status).to_have_text("回答 3件")
    assert a.locator(".answerStream .replyText").all_inner_texts() == replies
    assert not a.evaluate("CSS.highlights.has('reply-suffix')")
    wait(1350)
    capture("10-history")
    # Only exercise the real browser clipboard in the isolated lab. Never
    # open the native share sheet or send a message during a recorded run.
    if not a.evaluate("!!navigator.share"):
        a.context.grant_permissions(["clipboard-read", "clipboard-write"])
        if not desktop:
            press(a, "#menu")
            wait(550)
        press(a, "#settings")
        share = a.locator('[data-a="shareSite"]')
        share.scroll_into_view_if_needed()
        wait(950)
        capture("11-share")
        press(a, '[data-a="shareSite"]')
        expect(a.locator("output")).to_contain_text("リンクをコピー")
        assert a.evaluate("navigator.clipboard.readText()") == "https://ne3xs.com/"
        wait(1100)
        capture("12-copied")
        wait(850)
    audit = control("audit")
    print("First visit", a.viewport_size, "arrivals", arrivals, "audit", audit)
    (out / "report.json").write_text(json.dumps(dict(viewport=a.viewport_size,
        answers=arrivals, audit=audit, questionBox=original, switchBox=target), indent=2))
    assert audit == dict(accounts=4, prompts=1, answers=3, rewards=3,
                         unique_rewards=3, net=0, wallets=3000000, low=0)
