"""Run through the isolated flow.py fixture. No production requests."""


def verify_navigation(page, register, control):
    def settled(p, mode):
        p.wait_for_selector(f'body[data-mode="{mode}"] #model:not([aria-busy])')
        p.wait_for_function("""answer => !document.querySelector('dialog[open]') &&
            !history.state?.ne3xsSheet && !history.state?.ne3xsDrawer &&
            !document.querySelector('main').inert && !!history.state?.ne3xsAnswer === answer""",
            arg=mode == "answer", timeout=3000)

    def drawer(p, answer=False):
        p.wait_for_function("""answer => history.state?.ne3xsDrawer &&
            !history.state.ne3xsSheet && !!history.state.ne3xsAnswer === answer &&
            document.querySelector('main').inert && !document.querySelector('dialog[open]') &&
            document.querySelector('#menu').getAttribute('aria-expanded') === 'true'""",
            arg=answer, timeout=3000)

    a = page(0, 375, 812)
    register(a, True)
    settled(a, "ask")
    a.fill("#composer textarea", "下書きは残す")
    a.click("#model [data-id=answer]")
    settled(a, "answer")
    depth = a.evaluate("history.length")
    a.click("#balance")
    a.wait_for_selector("dialog[open] .funds")
    assert "確保中" not in a.inner_text("#fields")
    a.go_back()
    settled(a, "answer")
    a.go_back()
    settled(a, "ask")
    assert a.input_value("#composer textarea") == "下書きは残す"
    a.go_forward()
    settled(a, "answer")
    a.click("#model [data-id=ask]")
    settled(a, "ask")
    a.click("#model [data-id=answer]")
    settled(a, "answer")
    assert a.evaluate("history.length") == depth
    a.reload()
    settled(a, "answer")
    a.go_back()
    settled(a, "ask")
    # On mobile, the drawer sits above the mode and below any Settings sheet.
    a.tap("#menu")
    drawer(a)
    a.tap("#settings")
    a.go_back()
    drawer(a)
    a.go_back()
    settled(a, "ask")
    assert a.evaluate("document.activeElement.id") == "menu"
    a.go_forward()
    drawer(a)
    a.go_forward()
    a.wait_for_selector("dialog[open] .preferences")
    a.evaluate("history.go(-2)")
    settled(a, "ask")
    a.tap("#menu")
    drawer(a)
    a.keyboard.press("Escape")
    settled(a, "ask")
    depth = a.evaluate("history.length")
    for _ in range(2):
        a.tap("#menu")
        drawer(a)
        a.tap("#hide")
        settled(a, "ask")
    assert a.evaluate("history.length") <= depth
    a.tap("#model [data-id=answer]")
    settled(a, "answer")
    a.tap("#menu")
    drawer(a, True)
    a.go_back()
    settled(a, "answer")
    a.go_back()
    settled(a, "ask")
    a.tap("#menu")
    drawer(a)
    a.tap("#settings")
    a.set_viewport_size({"width": 812, "height": 375})
    a.wait_for_function("!document.querySelector('main').inert")
    a.go_back()
    settled(a, "ask")
    a.set_viewport_size({"width": 375, "height": 812})
    a.tap("#model [data-id=answer]")
    settled(a, "answer")
    a.tap("#menu")
    a.tap("#new")
    settled(a, "ask")
    assert a.input_value("#composer textarea") == "下書きは残す"
    # Forward into a dismissed wallet must not trap subsequent history pushes.
    a.tap("#balance")
    a.wait_for_selector("dialog[open] .funds")
    a.go_back()
    settled(a, "ask")
    a.go_forward()
    settled(a, "ask")
    a.tap("#model [data-id=answer]")
    settled(a, "answer")
    a.tap("#menu")
    drawer(a, True)
    a.go_back()
    settled(a, "answer")
    a.tap("#balance")
    a.wait_for_selector("dialog[open] .funds")
    a.evaluate("history.go(-2)")
    settled(a, "ask")
    assert a.input_value("#composer textarea") == "下書きは残す"
    # Registration directly into Answer must also get its own history entry.
    b = page(1, 1280, 800)
    b.add_init_script("window.WebSocket=undefined")
    b.reload()
    register(b, False)
    settled(b, "answer")
    b.go_back()
    settled(b, "ask")
    # Both changes must complete in order even if Back races the first POST.
    pending = []
    b.route("**/api/mode", lambda route: pending.append(route))
    b.click("#model [data-id=answer]")
    b.go_back()
    for mode in ["answer", "ask"]:
        for _ in range(100):
            if pending:
                break
            b.wait_for_timeout(20)
        request = pending.pop(0)
        assert request.request.post_data_json["mode"] == mode
        request.continue_()
    settled(b, "ask")
    assert control("audit")["prompts"] == 0
    # An actual, funded post must still show the reserved amount.
    assert control("fund")
    a.reload()
    settled(a, "ask")
    a.fill("#composer textarea", "追加分だけを確保")
    a.click("#price")
    a.fill("[name=limit]", "7")
    a.click("#apply")
    settled(a, "ask")
    a.click("#send")
    a.click("#apply")
    settled(a, "ask")
    a.wait_for_selector("#feed .bubble")
    a.click("#balance")
    assert "確保中 4 EMP" in a.inner_text("#fields"), a.inner_text("#fields")
    assert control("audit")["net"] == 0
    a.click("#x")
    settled(a, "ask")
    # A sibling tab can switch this account while its own question is open.
    # Receiving that mode must return to the inbox, with no self-reply actions.
    sibling = a.context.new_page()
    try:
        sibling.goto(a.url)
        sibling.wait_for_selector("body:not(.guest)")
        settled(sibling, "ask")
        sibling.click("#model [data-id=answer]")
        settled(sibling, "answer")
        a.bring_to_front()
        a.wait_for_selector('body[data-mode=answer] #feed.inbox', timeout=25000)
        settled(a, "answer")
        assert not a.is_visible("#feed .bubble, #feed .threadHead, #composer textarea")
        assert control("audit")["answers"] == 0
    finally:
        sibling.close()
    print("PASS modal, drawer, rotation, back, forward, draft, bounded history, reload, auth, racing switch, reserves and cross-tab mode")
