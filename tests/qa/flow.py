"""Authenticated Chromium regression scenarios with isolated D1, HTTPS and WSS.

Run from a project checkout with npm dependencies installed. Requires Node 24,
OpenSSL and Python Playwright with Chromium. Set CHROME for a custom executable.
  python tests/qa/flow.py /tmp/release release  # after npm run build
  python tests/qa/flow.py /tmp/http-loss http-loss
  python tests/qa/flow.py /tmp/navigation navigation
  python tests/qa/flow.py /tmp/spend spend
  python tests/qa/flow.py /tmp/chat chat
  python tests/qa/flow.py /tmp/media media
  python tests/qa/flow.py /tmp/legacy legacy
  python tests/qa/flow.py /tmp/phone first --record
  python tests/qa/flow.py /tmp/desktop first --desktop --record
Recording requires Playwright's FFmpeg. Only the external QA output directory receives screenshots and metrics.
"""

from playwright.sync_api import sync_playwright
from pathlib import Path
import os, subprocess, json, tempfile, argparse, time

root = Path(__file__).resolve().parent
project = root.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
parser.add_argument(
    "scenario", nargs="?", default="chat", choices=("tabs","keyflow","release", "http-loss", "navigation", "chat", "spend", "media", "first", "legacy")
)
parser.add_argument("--record", action="store_true", help="Record each context to a separate WebM")
parser.add_argument("--desktop", action="store_true", help="Use a desktop for the first-time asker")
args = parser.parse_args()
compiled = args.scenario in ("tabs","keyflow","release", "http-loss")
out = args.output.resolve()
out.mkdir(exist_ok=True, parents=True)


def control(msg):
    print(msg, file=server.stdin, flush=True)
    return json.loads(server.stdout.readline())


def shot(p, n):
    p.wait_for_timeout(190)
    p.screenshot(path=str(out / (n + ".png")))
    print(n, flush=True)


def wait(p, n=200):
    p.wait_for_timeout(n)


def run():
    with sync_playwright() as pw:
        b = pw.chromium.launch(
            executable_path=os.getenv("CHROME"),
            args=[
                "--disable-gpu",
                "--use-gl=disabled",
                "--disable-software-rasterizer",
                "--no-sandbox",
                "--no-proxy-server",
            ],
        )
        pages = []
        errs = []
        offsets = {}
        tracks = ("ask", "b", "c", "d")

        def check_frame(frame):
            # A retry can hide a server failure from the visible UI.
            if isinstance(frame, str):
                data = json.loads(frame)
                if (isinstance(data, list) and len(data) >= 2
                        and isinstance(data[0], int) and isinstance(data[1], int)
                        and 500 <= data[1] < 600):
                    errs.append(f"WSS status {data[1]}")

        def page(i, w, h):
            c = b.new_context(
                ignore_https_errors=True,
                locale="ja-JP",
                timezone_id="Asia/Tokyo",
                record_video_dir=str(out) if args.record else None,
                record_video_size=dict(width=w,height=h) if args.record else None,
                viewport=dict(width=w, height=h),
                has_touch=w < 500,
                is_mobile=w < 500,
                color_scheme="light" if i == 0 else "dark",
            )
            if args.scenario in ("http-loss","tabs"):
                c.add_init_script("window.WebSocket=undefined; sessionStorage.ne3xsLimits='1'")
            if not compiled:
                c.set_extra_http_headers({"x-qa": str(i)})
            c.route(
                "**/*",
                lambda r: r.continue_() if r.request.url.startswith(url) else r.abort(),
            )
            made = time.monotonic()
            p = c.new_page()
            offsets[tracks[i]] = (made + time.monotonic()) / 2
            p.set_default_timeout(6500)
            p.on("pageerror", lambda e: errs.append(str(e)))
            p.on("response", lambda r: errs.append(f"HTTP status {r.status}") if r.status >= 500 else None)
            p.on("websocket", lambda ws: ws.on("framereceived", check_frame))
            d = c.new_cdp_session(p)
            d.send("WebAuthn.enable")
            auth_id = d.send(
                "WebAuthn.addVirtualAuthenticator",
                {
                    "options": {
                        "protocol": "ctap2",
                        "transport": "internal",
                        "hasResidentKey": True,
                        "hasUserVerification": True,
                        "isUserVerified": True,
                        "automaticPresenceSimulation": True,
                    }
                },
            )
            p.test_auth=(d,auth_id["authenticatorId"])
            p.goto(url)
            p.wait_for_selector("#composer textarea")
            if not os.getenv("QA_UI"):
                assert p.locator("body[data-guest]").count() == 1
            pages.append(p)
            return p

        def register(p, ask):
            p.click("#account" if ask else "#model [data-id=answer]")
            p.check("#age")
            p.click("#apply")
            p.wait_for_selector("body:not(.guest)")

        def send(p, q):
            p.fill("#quick textarea", q)
            p.click("#quick button[type=submit]")

        def runflow():
            if args.scenario=="tabs":
                a=page(0,390,844)
                b=page(1,1200,800)
                a.set_input_files("#composer input[type=file]",[project / "nexus/crystal.png"]*6)
                a.wait_for_selector("#composer .clips button:nth-child(5)")
                assert a.locator("#composer .clips button").count()==5
                for _ in range(5):
                    a.locator("#composer .clips button").first.click()
                register(a,True)
                register(b,False)
                a.fill("#composer textarea","同一セッションでの待機")
                a.click("#send")
                b.wait_for_selector("#quickQuestion",timeout=20000)
                twin=b.context.new_page()
                twin.goto(url)
                twin.wait_for_selector("#quickQuestion",timeout=20000)
                twin.wait_for_timeout(4500)
                counts=[0,0]
                def seen(req,i):
                    if "/api/sync/events" in req.url:
                        counts[i]+=1
                for i,p in enumerate((b,twin)):
                    assert p.evaluate("!document.hidden && typeof WebSocket==='undefined'")
                    p.on("request",lambda req,i=i:seen(req,i))
                twin.wait_for_timeout(70000)
                print("70s same-session HTTP",counts)
                assert 20<=sum(counts)<=36,counts
                leader=(b,twin)[int(counts[1]>counts[0])]
                follower=twin if leader==b else b
                leader.close()
                before=sum(counts)
                follower.wait_for_timeout(6500)
                assert sum(counts)>before
                print("PASS takeover",counts)
                return
            if args.scenario=="keyflow":
                from keys116 import verify
                p=page(0,390,844)
                verify(p,register,control,*p.test_auth)
                assert not errs,errs
                return
            if args.scenario == "http-loss":
                from http_loss import exercise_loss
                exercise_loss(page, register, control)
                assert not errs, errs
                return
            if args.scenario == "release":
                from release_flow import verify
                verify(page, register, control, out, errs)
                return
            if args.scenario == "navigation":
                from navigation import verify_navigation
                verify_navigation(page, register, control)
                assert not errs, errs
                return
            if args.scenario == "first":
                from first_visit import exercise
                exercise(page, control, out, args.desktop)
                assert not errs, errs
                return
            a = page(0, int(os.getenv("W", 390)), int(os.getenv("H", 844)))
            shot(a, "01-home")
            register(a, True)
            shot(a, "02-logged")
            if not os.getenv("QA_UI"):
                assert not a.locator("#games, #playWords, #suggest, [data-game]").count()
            a.wait_for_selector("#boost")
            a.wait_for_selector("#price:enabled")
            if a.viewport_size["width"] <= 760:
                a.click("#menu")
                assert a.get_attribute("#menu", "aria-expanded") == "true"
                assert a.evaluate("document.activeElement.id") == "hide"
                a.keyboard.press("Escape")
                assert a.get_attribute("#menu", "aria-expanded") == "false"
                assert a.evaluate("document.activeElement.id") == "menu"
            if args.scenario == "spend":
                assert control("fund")
                a.reload()
                a.wait_for_selector("body:not(.guest)")
                def round_trip():
                    for role in ("answer", "ask"):
                        a.click(f"#model [data-id={role}]")
                        a.wait_for_selector(
                            f"body[data-mode={role}] #model:not([aria-busy])"
                        )

                a.set_input_files("#composer input[type=file]", project / "nexus/crystal.png")
                a.wait_for_selector("#send:enabled")
                round_trip()
                assert not a.input_value("#composer textarea")
                assert a.is_enabled("#send") and a.is_visible("#composer .clips button")
                for message in ["", '<b>確認</b> & "送信前"\n' + 'あ'*5900]:
                    a.fill("#composer textarea",message)
                    a.click("#send")
                    assert "現在の残高" in a.inner_text(".reviewPrice")
                    preview = a.locator("dialog[open] .reviewText")
                    assert preview.text_content() == (message or "画像 1件")
                    assert not preview.locator("*").count()
                    assert a.evaluate("""()=>!document.querySelector('#apply').dispatchEvent(
                        new MouseEvent('click',{detail:2,bubbles:true,cancelable:true}))""")
                    a.click(".reviewMedia summary")
                    a.wait_for_function("document.querySelector('.reviewMedia img')?.naturalWidth>0")
                    assert a.locator(".reviewMedia img").get_attribute("src").startswith("blob:")
                    assert preview.evaluate("el=>getComputedStyle(el).whiteSpace==='pre-wrap'")
                    if message:
                        assert a.inner_text("#fields .reviewFiles") == "画像 1件"
                    else:
                        assert not a.locator("#fields .reviewFiles").count()
                    assert preview.evaluate("""el=>el.scrollHeight<=el.clientHeight+1 &&
                      el.parentNode.scrollWidth<=el.parentNode.clientWidth+1""")
                    assert a.is_visible("#apply") and "3 EMP" in a.inner_text("#apply")
                    a.click("#x")
                    a.wait_for_selector(".reviewText", state="detached")
                    wait(a,150)
                    assert a.input_value("#composer textarea")==message
                    assert control("audit")["prompts"]==0
                a.fill("#composer textarea", "支払い条件を切り替え後にも維持する")
                a.click("#boost")
                a.click("#price")
                a.fill("[name=limit]", "9")
                a.click("#apply")
                shot(a, "03-before")

                def state():
                    return (
                        a.input_value("#composer textarea"),
                        a.inner_text("#price"),
                        a.get_attribute("#boost", "aria-pressed"),
                    )

                before = state()
                assert "9" in before[1] and before[2] == "true"
                round_trip()
                shot(a, "04-returned")
                after = state()
                a.click("#price")
                print(
                    "BEFORE",
                    before,
                    "AFTER",
                    after,
                    "LIMIT",
                    a.input_value("[name=limit]"),
                )
                assert after == before and a.input_value("[name=limit]") == "9"
                assert not errs and control("audit")["prompts"] == 0

                # A confirmed debit in another tab invalidates the open
                # editor, leaving the last accepted limit and draft intact.
                a.fill("[name=limit]", "14")
                peer = a.context.new_page()
                peer.goto(url)
                peer.wait_for_selector("#price:enabled")
                peer.fill("#composer textarea", "別タブで3 EMP使う")
                peer.click("#send")
                peer.click("#apply")
                peer.wait_for_selector("#feed .bubble")
                peer.close()
                a.bring_to_front()
                a.context.set_offline(True)
                a.wait_for_function("!navigator.onLine")
                a.context.set_offline(False)
                a.wait_for_function("document.querySelector('#balance').textContent.includes('12')")
                a.wait_for_selector("dialog[open]", state="hidden")
                assert state() == before and a.is_visible("#composer .clips button")
                a.click("#price")
                assert a.get_attribute("[name=limit]", "max") == "12"
                assert a.input_value("[name=limit]") == "9"
                a.fill("[name=limit]", "14")
                assert a.is_disabled("#apply")
                a.fill("[name=limit]", "12")
                a.click("#apply")
                assert "12" in a.inner_text("#price")
                assert control("audit")["prompts"] == 1
                print("PASS changed spending cap, draft and attachment preserved")

                # Re-login lands on Answer with a guest question, but no
                # active reply. Cancelling protects it, confirming removes it.
                a.click("#model [data-id=answer]")
                a.wait_for_selector("body[data-mode=answer] #model:not([aria-busy])")
                a.click("#account")
                a.click('[data-a=logout]')
                a.wait_for_selector("body.guest")
                a.fill("#composer textarea", "下書きの破棄を確認")
                a.set_input_files("#composer input[type=file]", project / "nexus/crystal.png")
                a.wait_for_selector("#composer .clips button")
                a.click("#account")
                a.click("[data-a=login]")
                a.wait_for_selector("body:not(.guest)[data-mode=answer]")
                a.wait_for_selector("dialog[open]", state="hidden")
                prompts = []
                def discard(d):
                    prompts.append(d.message)
                    if len(prompts) == 1:
                        d.dismiss()
                    else:
                        d.accept()
                a.on("dialog", discard)
                a.click("#model [data-id=ask]")
                assert a.get_attribute("body", "data-mode") == "answer"
                assert a.input_value("#composer textarea") == "下書きの破棄を確認"
                a.click("#model [data-id=ask]")
                a.wait_for_selector("body[data-mode=ask] #model:not([aria-busy])")
                assert prompts == ["下書きを破棄しますか？"] * 2
                for reload in (False, True):
                    if reload:
                        a.reload()
                        a.wait_for_selector("body:not(.guest)[data-mode=ask]")
                    assert not a.input_value("#composer textarea")
                    assert not a.locator("#composer .clips button").count()
                    assert a.is_disabled("#send")
                assert control("audit")["prompts"] == 1
                print("PASS guest question discard, cancel and reload")
                return
            x = page(1, 1280, 800)
            y = page(2, 375, 812)
            z = page(3, 390, 844)
            for p in (x, y, z):
                register(p, False)
            media = args.scenario == "media"
            shot(x, "03-wait")
            print("wss", control("status"))
            legacy = args.scenario == "legacy"
            q = ("三語でひとこと ✦ 月 / 猫 / 鍵\nこの3語をすべて使って、短い物語を作ってください。"
                 if legacy else "雨の日、どんな音楽を聴きたい？")
            a.fill("#composer textarea", q)
            a.click("#send")
            for p in (x, y, z):
                p.locator("#quickQuestion").filter(has_text=q).wait_for(timeout=14000)
            if legacy:
                assert a.locator(".bubble").text_content() == q
                for p in (x, y, z):
                    assert p.locator("#quickQuestion").text_content() == q
                    assert not p.locator(".roundCard, .wordTiles, .wordTrack").count()
                z.click("article [data-a=open]")
                z.wait_for_selector(".bubble")
                assert z.locator(".bubble").text_content() == q
                z.fill("#composer textarea", "月の鍵を探している猫のレコード。")
                assert not z.locator(".wordTrack").count()
                assert z.evaluate("document.documentElement.scrollWidth <= innerWidth")
            shot(a, "04-sent")
            shot(x, "05-desktop")
            shot(y, "06-phone")
            draft = "猫が月の鍵を拾った。" if legacy else "ボサノバ。部屋が小さなカフェになるから。"
            x.fill("#quick textarea", "変換中")
            x.dispatch_event("#quick textarea", "compositionstart")
            x.keyboard.press("Enter")
            x.dispatch_event("#quick textarea", "compositionend")
            assert x.input_value("#quick textarea").strip() == "変換中"
            assert control("audit")["answers"] == 0
            x.fill("#quick textarea", "")
            y.fill("#quick textarea", draft)
            if legacy:
                assert not y.locator(".wordTrack").count()
            y.eval_on_selector("#quick textarea", "e=>e.setSelectionRange(2,5)")
            assert control("cut 2")
            y.context.set_offline(True)
            if media:
                x.set_input_files(
                    "#quick input[type=file]", project / "nexus/crystal.png"
                )
                x.wait_for_selector("#quick button[type=submit]:enabled")
                assert x.input_value("#quick textarea") == ""
                shot(x, "06-attachment")
                x.click("#quick button[type=submit]")
                a.wait_for_selector(".answerStream article .received button img")
                a.click(".answerStream article .received button")
                shot(a, "07-enlarged")
                a.click(".imageViewer button")
            else:
                body = "👩🏽‍🎤" * 5 + " 窓を少し開けて、雨音と一緒に静かなピアノを。"
                send(x, body)
                text = a.locator(".answerStream .replyText").first
                text.wait_for()
                # Full ZWJ sequences and the whole reply are visible on arrival.
                assert text.text_content() == body
                assert not a.evaluate("CSS.highlights.has('reply-suffix') || CSS.highlights.has('reply-edge')")
                text.tap()
                assert not a.evaluate("CSS.highlights.has('reply-suffix')")
                assert text.text_content() == body
            a.wait_for_selector(".answerStream article")
            shot(a, "07-first")
            shot(y, "08-offline")
            assert y.input_value("#quick textarea") == draft
            y.context.set_offline(False)
            for j in range(60):
                if 2 in control("status"):
                    break
                wait(y, 100)
            assert 2 in control("status")
            assert (
                y.eval_on_selector(
                    "#quick textarea",
                    "e=>e===document.activeElement&&e.selectionStart===2&&e.selectionEnd===5",
                )
                and y.input_value("#quick textarea") == draft
            )
            shot(y, "09-restored")
            if a.is_visible("#menu"):
                a.click("#menu")
            a.click("#new")
            a.fill("#composer textarea", "下書きの続き")
            shot(a, "10-draft")
            y.click("#quick button[type=submit]")
            a.wait_for_selector("#threadTray button")
            shot(a, "11-toast")
            toast = a.locator("#threadTray button").first
            toast.focus()
            if legacy:
                z.click("#send")
            else:
                send(z, "古いレコードで、少しノイズの混じったジャズを。")
            a.locator("#threadTray").filter(has_text="レコード").wait_for()
            assert a.locator("#threadTray>div").count() == 1
            assert toast.evaluate("b => b === document.activeElement")
            a.wait_for_function("""()=>document.querySelector('#model [data-id=ask] .unreadCount')?.textContent.trim()==='2'""")
            shot(a, "12-grouped")
            a.locator("#threadTray button").first.click()
            # View receipts require 800ms continuous visibility before credit.
            a.locator(".answerStream article").nth(2).wait_for()
            wait(a, 1200)
            a.locator(".answerStream article").nth(2).scroll_into_view_if_needed()
            wait(a, 1100)
            if legacy:
                assert a.locator(".bubble").text_content() == q
                assert draft in a.locator(".replyText").all_text_contents()
                assert not a.locator(".roundCard, .wordScore, .wordTiles").count()
            shot(a, "13-stream")
            if a.is_visible("#menu"):
                a.click("#menu")
            a.click("#new")
            wait(a, 450)
            shot(a, "14-back")
            restored = a.input_value("#composer textarea") == "下書きの続き"
            print("draft after toast restored", restored)
            x.click("#balance")
            shot(x, "15-wallet")
            report = control("audit")
            print("AUDIT", report, "ERRORS", errs)
            (out / "report.json").write_text(
                json.dumps(
                    {"audit": report, "errors": errs, "draftRestored": restored},
                    ensure_ascii=False,
                )
            )
            assert (
                report
                == dict(
                    accounts=4,
                    prompts=1,
                    answers=3,
                    rewards=3,
                    unique_rewards=3,
                    net=0,
                    wallets=3000000,
                    low=0,
                )
                and not errs
            )
            assert (
                restored
            ), "Draft lost when returning from a notification via New question"

        try:
            runflow()
            assert not errs, errs
        except Exception:
            state = None if compiled else control("status")
            print("ERRORS", errs, state, control("audit"))
            for i, p in enumerate(pages):
                if p.is_closed():
                    continue
                print(i, p.inner_text("body")[-160:])
                p.screenshot(path=str(out / f"fail{i}.png"))
            raise
        finally:
            if args.record:
                (out / "offsets.json").write_text(json.dumps(offsets))
                for p in pages:
                    p.context.close()
                for p, name in zip(pages, offsets):
                    p.video.save_as(str(out / (name + ".webm")))
                    p.video.delete()
            b.close()


with tempfile.TemporaryDirectory() as folder:
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            folder + "/key",
            "-out",
            folder + "/cert",
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
        ],
        check=True,
        capture_output=True,
    )
    with subprocess.Popen(
        ["node", str(root / ("release-lab.mjs" if compiled else "lab.mjs")), folder],
        cwd=project,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as server:
        try:
            url = "https://localhost:" + str(int(server.stdout.readline())) + "/"
            run()
        finally:
            server.stdin.close()
            try:
                server.wait(timeout=8)
            except subprocess.TimeoutExpired:
                server.kill()
