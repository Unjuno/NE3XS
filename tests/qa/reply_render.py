"""Offline Chromium regression. Run python tests/qa/reply_render.py (optionally set CHROME).
Pass a previous ui.js to compare synchronous render costs using the same DOM and CSS.
"""
from pathlib import Path
from statistics import median
from urllib.parse import urlparse
import os
import sys
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2] / "nexus"
fixture = """
// Added only to the intercepted test response.
const now=serverSeconds();
window.drawTest=(rows,balance=0,english=false,tag='普通の質問')=>{
  en=english; scope="fixture"; active="question";
  data={local:scope,mode,fee:3,balance,history:[],replies:rows.slice().reverse(),
    prompts:[{id:active,body:tag,context:"[]",created:now,expires:now+3600,kind:"adaptive",mine:1}]};
  render();
};
window.priceTest=(english)=>{
  en=english; scope="fixture"; active="";
  data={local:scope,mode,fee:3,balance:1e12,history:[],prompts:[],replies:[]};
  cfg.priority=1;
  spendLimit={scope,base:estimate(cfg),max:1000000};
  render();
};
window.feedTest=(count,repeat=1)=>{
  const rows=Array.from({length:count},(_,index)=>({
    id:"r"+index,p:"question",body:(repeat===1?"誰かの答え <script> & '🌧️' ":
        "雨が降った日は、家でゆっくり本を読んでいます。").repeat(repeat)+index
  }));
  drawTest(rows);
  return rows;
};
window.freshTest=rows=>{if(typeof freshAnswers!=="undefined")for(const r of rows)freshAnswers.add(r.id);drawTest(rows)};
"""


def load(browser, source, legacy_toolbar=False):
    page = browser.new_page(viewport=dict(width=390, height=844), locale="ja-JP")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def route(request):
        path = urlparse(request.request.url).path
        if path == "/":
            html = (root / "index.html").read_text()
            # Only benchmarking: give both variants the same inert element
            # required by older clients. Normal regressions use the real HTML.
            if legacy_toolbar:
                html = html.replace('<button type="button" id="boost"',
                                    '<button type="button" id="games"></button>'
                                    '<button type="button" id="boost"')
            return request.fulfill(content_type="text/html", body=html.replace(
                '<body class="guest">', '<body class="guest" data-guest>'))
        if path == "/ui.js":
            return request.fulfill(content_type="application/javascript", body=source+fixture)
        if path in {"/style.css", "/context.mjs", "/crystal.png"}:
            return request.fulfill(path=str(root / path[1:]))
        return request.fulfill(json={})
    page.add_init_script('Object.defineProperty(navigator, "onLine", {value:false})')
    page.route("**/*", route)
    page.goto("https://localhost/")
    assert not errors, errors
    return page, errors


def check(browser):
    page, errors = load(browser, (root / "ui.js").read_text())
    page.evaluate("""()=>{
      const assert=(ok,name)=>{if(!ok)throw Error(name)};
      const all=()=>[...document.querySelectorAll(".answerStream .response")];
      const order=()=>all().map(x=>x.dataset.answer).join(",");
      const [a,b,c,d]=feedTest(4);
      const [,second,third]=all();
      const text=second.querySelector(".replyText");
      assert(text.textContent===b.body && !text.children.length,"text escaping");
      const control=second.querySelector(".more");
      control.focus({preventScroll:true});
      drawTest([b,c]);
      assert(order()==="r1,r2" && document.activeElement===control,"trim focus");
      drawTest([d,b,a,c]);
      assert(order()==="r3,r1,r0,r2" && all()[1]===second && all()[3]===third,"order");
      drawTest([d,b,a,c],1000000);
      assert(second.querySelector('[data-a="tip"]') && text.isConnected,"wallet");
      drawTest([d,{...b,tipped:1},c],1000000);
      assert(order()==="r3,r1,r2" && text.isConnected && second.querySelector("small"),"paid");
      drawTest([{...b,body:"new text"}],0,true);
      assert(order()==="r1" && all()[0].querySelector(".replyText").textContent==="new text"
        && all()[0].querySelector(".more").ariaLabel==="Reply actions","new text & locale");
      // Old posts, including exact legacy templates, must remain literal text.
      for(const [english,body] of [
        [false,"三語でひとこと ✦ 月 / 猫 / 鍵\\nこの3語をすべて使って、短い物語を作ってください。"],
        [false,"究極の二択 ✦ 空を飛べる / 海の中で暮らせる\\nどちらを選ぶ？ 理由も一言添えてください。"],
        [true,"One more line ✦ My shadow took the day off.\\nWhat happens next? Add just one line."],
        [true,"Three in one ✦ moon / cat / key\\nUse all three words in one short story."],
        [false,"<b>質問</b> & '引用'"]
      ]){
        drawTest([a,b],0,english,body);
        const question=document.querySelector("#feed .bubble");
        assert(question.textContent===body && !question.children.length,"plain question");
        assert(!document.querySelector(".wordScore,.wordTrack,.roundCard,.wordTiles"),"no score or tiles");
        assert(all()[1].querySelector(".replyText").textContent===b.body,"preserve answer");
      }
      drawTest([]);
      assert(!all().length,"empty");
      freshTest([{...d,body:"👩‍💻試験です。"}]);
      assert(all()[0].querySelector(".replyText").textContent==="👩‍💻試験です。" && !CSS.highlights?.has("reply-suffix"),"immediate full text");
      const anchor=all()[0].querySelector(".replyText");
      drawTest([{...d,body:"👩‍💻試験です。"}],1000000);
      assert(anchor.isConnected && !CSS.highlights?.has("reply-edge"),"wallet update retains text");
      window.composerWrites=0;
      const mo=new MutationObserver(changes=>window.composerWrites+=changes.length);
      mo.observe(document.querySelector("#composer"),{subtree:true,attributes:true,childList:true});
    }""")
    page.wait_for_function("!document.querySelector('.unreadCount')", timeout=3000)
    assert page.evaluate("""()=>!window.composerWrites && !document.querySelector(".unreadDot")
        && document.querySelector("#menu").ariaLabel==="履歴と設定" """)
    page.evaluate("""()=>{
      const batch=Array.from({length:104},(_,i)=>({id:"burst"+i,p:"question",body:"長い回答です。".repeat(50)}));
      batch.push({id:"short",p:"question",body:"👍"});
      freshTest(batch);
      if(document.querySelectorAll(".answerStream .response").length!==105 ||
         CSS.highlights?.has("reply-suffix") || CSS.highlights?.has("reply-edge"))
        throw Error("burst must be fully visible immediately");
    }""")
    page.emulate_media(reduced_motion="reduce")
    page.wait_for_function("!CSS.highlights.has('reply-edge')")
    page.evaluate("""()=>freshTest([{id:"test",p:"question",body:"動きを減らす"}])""")
    assert not page.evaluate("CSS.highlights.has('reply-edge')")
    assert not errors, errors
    page.close()
    print("PASS reply stream")


def check_toolbar(browser):
    page, errors = load(browser, (root / "ui.js").read_text())
    field = page.locator("#composer textarea")
    for width in (320, 375, 390, 480, 1280):
        page.set_viewport_size({"width": width, "height": 812})
        for english in (True, False):
            page.evaluate("english=>priceTest(english)", english)
            for length in (0, 3, 6000, 0):
                field.fill("雨" * length)
                assert page.evaluate("""()=>{
                  const toolbar=document.querySelector("#composer .toolbar");
                  const box=selector=>toolbar.querySelector(selector).getBoundingClientRect();
                  const button=box("#send"), price=box("#price"), pick=box(".pick");
                  return toolbar.scrollWidth<=toolbar.clientWidth+1 &&
                    price.height<=button.height && price.right<=button.left &&
                    button.right<=innerWidth && Math.abs(button.y-pick.y)<=2 &&
                    document.querySelector("#price").textContent.includes("1000000 EMP");
                }"""), (width, english, length)
    assert not errors, errors
    page.close()
    print("PASS narrow toolbar and maximum spend")


def measure(browser, previous):
    baseline = previous.read_text()
    legacy_toolbar = "#games" in baseline
    pages = [load(browser, source, legacy_toolbar)
             for source in (baseline, (root / "ui.js").read_text())]
    for size, burst in [(4, False), (104, False), (300, False), (104, True)]:
        values = [[], []]
        for i in range(11):
            for k in ([0, 1] if i % 2 else [1, 0]):
                page, errors = pages[k]
                ms = page.evaluate("""([count, burst])=>{
                  const rows=feedTest(count,10);
                  if(burst)drawTest([]);
                  const start=performance.now();
                  if(burst)freshTest(rows);
                  else for(let i=0;i<10;i++)drawTest(rows.map(r=>({...r})));
                  return (performance.now()-start)/(burst?1:10);
                }""", [size, burst])
                assert not errors, errors
                if i:
                    values[k].append(ms)
        print(size, "arrival" if burst else "refresh", "JS ms/render, min/median/max",
              [(min(v), median(v), max(v)) for v in values])
    for page, _ in pages:
        page.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("CHROME"))
    print(browser.version)
    check(browser)
    check_toolbar(browser)
    if len(sys.argv) > 1:
        measure(browser, Path(sys.argv[1]))
    browser.close()
