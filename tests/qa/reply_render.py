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
window.feedTest=(count,repeat=1)=>{
  const rows=Array.from({length:count},(_,index)=>({
    id:"r"+index,p:"question",body:(repeat===1?"誰かの答え <script> & '🌧️' ":
        "雨が降った日は、家でゆっくり本を読んでいます。").repeat(repeat)+index
  }));
  drawTest(rows);
  return rows;
};
window.freshTest=rows=>{for(const r of rows)freshAnswers.add(r.id);drawTest(rows)};
"""


def load(browser, source):
    page = browser.new_page(viewport=dict(width=390, height=844), locale="ja-JP")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def route(request):
        path = urlparse(request.request.url).path
        if path == "/":
            html = (root / "index.html").read_text()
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
      drawTest([a,b],0,false,"三語でひとこと ✦ 月 / 猫 / 鍵\\nこの3語をすべて使って、短い物語を作ってください。");
      assert(all()[1].querySelector(".wordScore"),"word score");
      drawTest([]);
      assert(!all().length,"empty");
      freshTest([{...d,body:"👩‍💻試験です。"}]);
      assert([...CSS.highlights.get("reply-edge")][0].toString()==="👩‍💻","grapheme");
      const anchor=all()[0].querySelector(".replyText");
      drawTest([{...d,body:"👩‍💻試験です。"}],1000000);
      assert(anchor.isConnected && CSS.highlights.has("reply-edge"),"animation survives");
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
      const animated=[...CSS.highlights.get("reply-edge")]
        .map(r=>r.startContainer.parentElement.dataset.reply).join(",");
      if(animated!=="burst101,burst102,burst103")throw Error(animated);
    }""")
    page.emulate_media(reduced_motion="reduce")
    page.wait_for_function("!CSS.highlights.has('reply-edge')")
    page.evaluate("""()=>freshTest([{id:"test",p:"question",body:"動きを減らす"}])""")
    assert not page.evaluate("CSS.highlights.has('reply-edge')")
    assert not errors, errors
    page.close()
    print("PASS reply stream")


def measure(browser, previous):
    pages = [load(browser, src.read_text()) for src in (previous, root / "ui.js")]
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
    if len(sys.argv) > 1:
        measure(browser, Path(sys.argv[1]))
    browser.close()
