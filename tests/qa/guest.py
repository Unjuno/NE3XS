"""Local guest regressions. Requires Playwright Chromium. AXE_JS optionally points to axe.min.js."""
from pathlib import Path
from urllib.parse import urlparse
import os

from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2] / "nexus"
axe = os.getenv("AXE_JS")
cases = [(390, 844, "ja"), (320, 568, "en"), (1280, 800, "ja"),
         (420, 649, "ja"), (844, 390, "en"), (375, 812, "en")]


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
    page.click("#games")
    check("games")
    page.click('[data-game="0"]')
    check("word")
    page.click("#x")
    page.click("#menu")
    check("settings")
    share = page.locator('[data-a="shareSite"]')
    page.evaluate("""() => {
        history.replaceState(history.state,"","/?draft=private#thread");
        Object.defineProperty(navigator,"share",{configurable:true,value:async msg=>window.shared=msg});
        Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async t=>window.copied=t}});
    }""")
    share.click()
    assert page.evaluate("window.shared") == {"title": "NE3XS", "url": "https://ne3xs.com/"}
    page.evaluate("""Object.defineProperty(navigator,"share",{value:async()=>{
        throw new DOMException("Cancel","AbortError")}})""")
    share.click()
    assert page.evaluate("window.copied") is None
    page.evaluate("""Object.defineProperty(navigator,"share",{value:null});
        Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async t=>window.copied=t}})""")
    share.click()
    assert page.evaluate("window.copied") == "https://ne3xs.com/"
    page.evaluate("Object.defineProperty(navigator,'clipboard',{value:null})")
    share.click()
    expect(page.locator("#siteAddress")).to_have_value("https://ne3xs.com/")
    page.evaluate('history.replaceState(history.state,"","/")')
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
    if width > 760:
        draft.dispatch_event("compositionstart")
        draft.press("Enter")
        draft.dispatch_event("compositionend")
        expect(page.locator("dialog")).not_to_be_visible()
    text = "雨の日に行きたい場所は？" if lang == "ja" else "Where would you go on a rainy day?"
    draft.fill(text)
    check("draft")
    send.click()
    check("join")
    expect(page.locator("#apply")).to_be_disabled()
    page.check("#age")
    check("consent")
    page.click("[data-a=terms]")
    check("terms")
    page.click("#x")
    expect(page.locator("#age")).to_be_checked()
    page.click("#apply")
    expect(page.locator("output")).to_contain_text(
        "確認が完了しませんでした" if lang == "ja" else "verification did not finish")
    page.keyboard.press("Escape")
    expect(page.locator("dialog")).not_to_be_visible()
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
