"""Local guest regressions. Requires Playwright Chromium. AXE_JS optionally points to axe.min.js."""
from pathlib import Path
from urllib.parse import urlparse
import os

from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2] / "nexus"
axe = os.getenv("AXE_JS")
cases = [(390, 844, "ja"), (320, 568, "en"), (1280, 800, "ja"),
         (568, 320, "ja"), (420, 649, "ja"), (844, 390, "en"), (375, 812, "en")]


def route(r):
    path = urlparse(r.request.url).path
    if path == "/":
        html = (root / "index.html").read_text()
        return r.fulfill(content_type="text/html", body=html.replace(
            '<body class="guest">', '<body class="guest" data-guest>'))
    if path == "/api/options":
        return r.fulfill(json={"options": {}})
    if path in {"/style.css", "/ui.js", "/context.mjs", "/crystal.png"}:
        return r.fulfill(path=str(root / path[1:]))
    r.fulfill(status=404, json={"error": "NOT_FOUND"})


def exercise(browser, width, height, lang, blocked=False):
    page = browser.new_page(viewport=dict(width=width, height=height),
                            reduced_motion="reduce", locale=lang, has_touch=width < 500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", route)
    page.set_default_timeout(4000)
    if blocked:
        page.add_init_script("""for (const key of ['localStorage','sessionStorage','indexedDB'])
            Object.defineProperty(window, key, {get(){throw new DOMException('Disabled','SecurityError')}})""")
    page.add_init_script("""PublicKeyCredential.parseCreationOptionsFromJSON = x => x;
        navigator.credentials.create = async () => {throw new DOMException("raw error", "NotAllowedError")}""")
    page.goto("https://localhost/")
    draft = page.locator("#composer textarea")
    send = page.locator("#send")
    expect(page.locator("html")).to_have_attribute("lang", lang)
    expect(send).to_be_disabled()
    if blocked:
        page.click("#language")
        expect(page.locator("html")).to_have_attribute("lang", "en" if lang == "ja" else "ja")
        page.click("#language")
    scan = axe and not blocked and width in (390, 320)
    if scan:
        page.add_script_tag(path=axe)

    def check(state):
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), state
        if scan:
            issues = page.evaluate("""async () => (await axe.run({runOnly:{type:'tag',
              values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}))
              .violations.map(v => [v.id, v.nodes.map(n=>n.target)])""")
            assert not issues, (width, state, issues)

    check("home")
    expect(page.locator("#games, #playWords, #suggest, [data-game]")).to_have_count(0)
    expect(page.locator("#composer .pick input[type=file]")).to_have_count(1)
    expect(page.locator("#boost")).to_be_hidden()
    expect(page.locator("#guestPrice")).to_have_text("初回無料" if lang == "ja" else "First free")
    expect(send).to_be_in_viewport()
    if height >= 568:
        expect(page.locator("#how")).to_be_in_viewport()
        page.click("#how")
        expect(page.locator("#fields .steps section")).to_have_count(4)
        page.click('#fields [data-a=privacy]')
        expect(page.locator("#fields .legal")).to_be_visible()
        page.click("#x")
        expect(page.locator("#fields .steps")).to_be_visible()
        page.click("#apply")
        page.wait_for_function("!history.state?.ne3xsSheet")
    page.click("#menu")
    check("settings")
    expect(page.locator("dialog")).to_have_attribute("aria-modal","true")
    expect(page.locator(".releaseId")).to_have_text("NE3XS v122")
    page.focus("#x")
    page.keyboard.press("Shift+Tab")
    expect(page.locator("#apply")).to_be_focused()
    page.keyboard.press("Tab")
    expect(page.locator("#x")).to_be_focused()
    if blocked:
        page.select_option("select[name=replyPreview]", "off")
        expect(page.locator("#prefStatus")).to_be_visible()
        expect(page.locator("#prefStatus")).to_contain_text("このページでのみ")
    page.click("[data-a=guide]")
    check("guide")
    page.click("#x")
    if page.is_visible("dialog"):
        page.click("#x")
    draft.focus()
    start = send.bounding_box()["y"]
    draft.fill("雨")
    expect(send).to_be_enabled()
    delta = send.bounding_box()["y"] - start
    assert abs(delta) < 1, (width, delta)
    if height >= 720:
        draft.fill("雨\n空")
        second = send.bounding_box()["y"] - start
        assert abs(second) < 1, (width, "two lines", second)
        draft.fill("雨")
    if width > 760:
        draft.dispatch_event("compositionstart")
        draft.press("Enter")
        draft.dispatch_event("compositionend")
        expect(page.locator("dialog")).not_to_be_visible()
    draft.fill("雨" * 6000)
    expect(page.locator("#remaining")).to_contain_text(
        "入力上限" if lang == "ja" else "Limit reached")
    check("at limit")
    draft.fill("")
    expect(send).to_be_disabled()
    expect(page.locator("#remaining")).to_be_hidden()
    text = "雨の日に行きたい場所は？" if lang == "ja" else "Where would you go on a rainy day?"
    draft.fill(text)
    check("draft")
    page.context.set_offline(True)
    offline = "オフライン" if lang == "ja" else "Offline"
    expect(page.locator("#note")).to_contain_text(offline)
    expect(page.locator("#note.disconnected")).to_be_visible()
    assert page.locator("#note").evaluate("el=>el.getBoundingClientRect().bottom<=innerHeight+1")
    send.click()
    expect(page.locator("output")).to_contain_text(offline)
    expect(page.locator("dialog")).not_to_be_visible()
    expect(draft).to_have_value(text)
    page.context.set_offline(False)
    expect(page.locator("#note")).not_to_contain_text(offline)
    assert not page.is_visible("output")
    expect(draft).to_have_value(text)
    send.click()
    check("join")
    expect(page.locator("#fields .reviewText")).to_have_text(text)
    expect(page.locator("#apply")).to_be_disabled()
    page.check("#age")
    check("consent")
    assert page.eval_on_selector(".joinTerms", """el=>{
        const consent=el.querySelector(".consent").getBoundingClientRect();
        const links=el.querySelector(".policies").getBoundingClientRect();
        return consent.bottom<=links.top+1;
    }"""), (width,height,lang)
    page.click("[data-a=terms]")
    check("terms")
    page.click("#x")
    expect(page.locator("#age")).to_be_checked()
    # The offline notice used to cover the retry button in a short dialog.
    page.context.set_offline(True)
    expect(page.locator("#note")).to_contain_text(offline)
    page.click("#apply")
    expect(page.locator("dialog output")).to_contain_text(offline)
    page.context.set_offline(False)
    expect(page.locator("#note")).not_to_contain_text(offline)
    assert not page.is_visible("output")
    def retry_accessible():
        return page.eval_on_selector("#apply", """button=>{
            const r=button.getBoundingClientRect();
            return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===button;
        }""")
    assert retry_accessible(), (width,height,lang)
    page.click("#apply")
    expect(page.locator("output")).to_contain_text(
        "確認が完了しませんでした" if lang == "ja" else "verification did not finish")
    # A later connection event must not erase the unrelated passkey error.
    page.evaluate("window.dispatchEvent(new Event('online'))")
    assert page.is_visible("dialog output")
    assert retry_accessible(), (width,height,lang)
    page.keyboard.press("Escape")
    expect(page.locator("dialog")).not_to_be_visible()
    expect(draft).to_have_value(text)
    page.wait_for_function("!history.state?.ne3xsSheet")
    send.click()
    page.keyboard.press("Escape")
    page.wait_for_function("!history.state?.ne3xsSheet")
    page.click("#model [data-id=answer]")
    page.click("#x")
    page.wait_for_function("history.state?.ne3xsGuestAnswer && !history.state?.ne3xsSheet")
    page.go_back()
    page.wait_for_function("!history.state?.ne3xsGuestAnswer")
    assert page.url=="https://localhost/"
    expect(draft).to_have_value(text)
    if not blocked:
        page.wait_for_function("!history.state?.ne3xsSheet")
        page.reload()
        expect(draft).to_have_value(text)
    assert not errors, errors
    print(width, height, lang, "blocked" if blocked else "normal", "offset", delta, "PASS")
    page.close()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv("CHROME"))
    for case in cases:
        exercise(browser, *case)
    exercise(browser, *cases[0], blocked=True)
    browser.close()
