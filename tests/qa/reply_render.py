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


def load(browser, source, legacy_toolbar=False, zone=None):
    page = browser.new_page(viewport=dict(width=390, height=844), locale="ja-JP", timezone_id=zone)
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
    # Keep network timers stopped, even when testing an isolated form submit.
    page.add_init_script('Object.defineProperty(navigator, "onLine", {get:()=>!!window.onlineForSubmit})')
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


def check_arrivals(browser):
    """A hidden or occluded feed cannot acknowledge a question or answer."""
    page, errors = load(browser, (root / "ui.js").read_text() + """
    window.arrive=(a,ids,hidden=true,haveReply=false)=>{
      const stamp=serverSeconds();
      Object.defineProperty(document,"hidden",{value:hidden,configurable:true});
      const q=id=>({id,body:"非公開 "+id,context:"[]",created:stamp,expires:stamp+3600,kind:"adaptive"});
      scope="fixture";mode=a?"answer":"ask";active=a?"":"self";
      data={local:scope,mode,fee:3,balance:0,history:[],
        replies:haveReply?[{id:"reply",p:"self",body:"非公開の回答"}]:[],
        prompts:[{...q("self"),mine:1},...ids.map(q)]};
      render();
    };
    window.secondArrival=()=>{data.replies.unshift({id:"second",p:"self",body:"secret"});render();render()};
    window.emptyTest=async()=>{
      data.prompts=[];data.replies=[];data.history=[{kind:"tip",delta:1e6}];active="";
      render();
      if(!$("#hist").textContent.includes("ウォレット"))throw Error("wallet listed as questions");
      archive=[{id:"local",body:"ブラウザ内",context:"[]",replies:[]}];
      await cache(true);
      archive=[];
      await cache(false);
      render();
    };
    window.stackNotices=()=>{
      clearCards();
      arrive(true,["one","two","three"]);
      for (const item of data.prompts) if (!item.mine) threadNotice(item);
    };
    window.threadHitTest=()=>{
      clearCards();
      arrive(false,["other"],false);
      const targets=[$("#model [data-id=answer]"),$(".threadHead [data-a=more]")];
      const hits=targets.map(el=>{
        const r=el.getBoundingClientRect();
        return ()=>el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
      if(!hits.every(hit=>hit()))throw Error("controls unavailable before notice");
      const other=data.prompts[1];
      other.mine=1;
      threadNotice(other,{id:"different-reply",body:"別の回答"});
      const tray=threadTray.getBoundingClientRect();
      return hits.every(hit=>hit()) && tray.height>0 && tray.bottom<=innerHeight &&
        tray.top>=$("#scroll").getBoundingClientRect().bottom;
    };
    window.trayTest=()=>{
      const assert=(ok,label)=>{if(!ok)throw Error(label)};
      arrive(true,["first","second","covered"],true);
      const [own,first,second,covered]=data.prompts;
      const preview=()=>$("#threadTray span")?.textContent;
      covered.covered=1;
      covered.extraUntil=serverSeconds()-1;
      render();
      threadNotice(covered);
      assert(!preview() && incoming.size===2,"fulfilled offer filtered");
      threadNotice(first);threadNotice(second);threadNotice(second);
      const more=$("#threadTray .noticeNext");
      assert(threadTray.childElementCount===1 && preview()===second.body &&
             !more.hidden && more.textContent==="+1","group by prompt");
      more.focus();more.click();
      assert(preview()===first.body && document.activeElement===$("#threadTray .noticeNext") &&
             incoming.size===2,"cycle without reading");
      second.covered=1;
      render();
      assert(preview()===first.body && $("#threadTray .noticeNext").hidden,"prune on refresh");
      first.covered=1;
      $("#threadTray button").click();
      assert(!active && !preview(),"recheck before opening");
      own.covered=1;
      setPreference("replyPreview","off");
      threadNotice(own,{id:"private",body:"非公開の回答"});
      assert(preview() && !threadTray.textContent.includes("非公開"),"private reply to covered prompt");
    };
    """)
    answer = '#model [data-id=answer] .unreadCount'
    ask = '#model [data-id=ask] .unreadCount'
    def count(selector, n):
        page.wait_for_function(
            "([s,n])=>Number(document.querySelector(s)?.textContent||0)===n",
            arg=[selector,n], timeout=3000)
        assert page.locator(selector).count() == (1 if n else 0)
    page.evaluate("arrive(true,['one','two'],true,true)")
    page.evaluate("arrive(true,['one','two'],true,true)")
    count(ask, 1)
    count(answer, 2)
    assert page.title()=="(3) NE3XS"
    page.evaluate("secondArrival()")
    count(ask, 2)
    assert page.title()=="(4) NE3XS"
    assert page.locator(".arrivalStatus").text_content()=="未読の回答 2件"
    page.click("#menu")
    page.evaluate("arrive(true,['one','two'],false,true)")
    page.wait_for_timeout(100)
    count(answer, 2)
    assert page.title()=="(3) NE3XS"
    page.click("#hide")
    count(answer, 1)
    page.evaluate("arrive(true,['one'],false,true)")
    count(answer, 0)
    count(ask, 1)
    page.evaluate("arrive(false,[],true,true)")
    assert page.title()=="(1) NE3XS"
    page.evaluate("arrive(false,[],false,true)")
    count(ask, 0)
    page.evaluate("arrive(false,[],true,true)")
    assert page.title()=="NE3XS"
    page.evaluate("arrive(false,[],false,false)")
    page.evaluate("emptyTest()")
    assert page.locator("#hist button").inner_text()=="ブラウザ内"
    page.evaluate("arrive(false,[],false,false)")
    assert page.locator("#hist button").count()==2
    page.evaluate("""()=>{
      arrive(true,[],true,false);
      drawTest([{id:'fresh',p:'question',body:'reply'}]);
    }""")
    count(ask, 1)
    for user in ["other", "fixture"]:
        page.evaluate("""user=>window.dispatchEvent(new StorageEvent("storage",{
          key:"read:"+user, newValue:JSON.stringify(["fresh"])}))""", user)
        count(ask, 1 if user=="other" else 0)
    assert page.title()=="NE3XS"
    page.evaluate("trayTest()")
    for w,h in [(320,568),(375,667),(360,720),(375,812),(1280,800)]:
        page.set_viewport_size(dict(width=w,height=h))
        page.evaluate("stackNotices()")
        assert page.evaluate("""()=>{
          const $=s=>document.querySelector(s), threadTray=$("#threadTray"), t=threadTray.getBoundingClientRect();
          return threadTray.childElementCount===1 && $(".noticeNext").textContent==="+2" &&
            t.top>=0 && t.bottom<=innerHeight && ["#model",".a1mark","#quick"].every(sel=>{
              const r=$(sel).getBoundingClientRect();
              return !r.width || t.bottom<=r.top || t.top>=r.bottom || t.left>=r.right || t.right<=r.left;
            });
        }"""),(w,h)
    for w,h in [(320,568),(375,667),(390,844),(430,932),(568,320),(844,390),(1280,800)]:
        page.set_viewport_size(dict(width=w,height=h))
        assert page.evaluate("threadHitTest()"), (w,h)
    assert not errors, errors
    page.close()
    print("PASS arrival counts, title, drawer visibility, local history, grouped notifications")


def check_quotes(browser):
    """A visible wallet follows the server quote. A stale action cannot submit."""
    source = (root / "ui.js").read_text() + """
    window.showQuote = async (free,balance=1e6) => {
      const end=Date.parse("2026-12-30T09:24:03Z");
      await sync(true,{
        local:"fixture", mode:"ask", pressure:0, balance, reserved:0,
        fee:free?0:3, freeAt:free?0:end/1000, dailyFree:free, serverTime:end+(free?1000:-10000),
        events:[], replies:[], prompts:[], history:[], keys:[]
      });
      if(offline)throw Error("quote refresh failed");
    };
    window.checkSettings=settings;
    window.review=()=>{
      window.onlineForSubmit=true;
      try{$("#composer").requestSubmit()}finally{window.onlineForSubmit=false}
    };
    """
    for zone, time in [("UTC","9:24:03"),("Asia/Tokyo","18:24:03")]:
        page, errors = load(browser, source, zone=zone)
        page.set_default_timeout(4000)
        page.evaluate("showQuote(false)")
        page.evaluate("checkSettings()")
        assert page.locator(".preferences h3").count()==2
        assert page.evaluate("document.activeElement.id==='x'")
        for _ in range(3):
            page.keyboard.press("Tab")
            assert page.evaluate("document.activeElement.closest('dialog')!==null")
        page.keyboard.press("Escape")
        page.wait_for_function("!history.state?.ne3xsSheet")
        page.click("#balance")
        message = page.locator("#fields p").first
        assert time in message.inner_text() and "端末時刻" in message.inner_text()
        assert ("UTC" if zone=="UTC" else "JST") in message.inner_text()
        page.evaluate("showQuote(true)")
        assert "1回無料" in message.inner_text()
        assert not page.is_visible("#apply")
        page.click("#x")
        page.wait_for_function("!history.state?.ne3xsSheet")
        text = "本文は変えずに残す"
        for balance in [1000000,4000000]:
            page.evaluate("amount=>showQuote(false,amount)", balance)
            page.fill("#composer textarea",text)
            page.evaluate("review()")
            assert page.is_visible("dialog [data-quote]")
            if balance>=3000000:
                assert "3 EMP" in page.inner_text(".reviewPrice")
                assert page.evaluate("document.querySelector('.reviewPrice').nextElementSibling.matches('.reviewText')")
                assert page.evaluate("""()=>{
                  const apply=document.querySelector('#apply');
                  const send=document.querySelector('#send');
                  const tap=()=>new MouseEvent('click',{bubbles:true,cancelable:true,detail:1,clientX:190,clientY:640});
                  send.addEventListener('click',e=>e.preventDefault(),{once:true});
                  send.dispatchEvent(tap());
                  return !apply.dispatchEvent(tap()) && !apply.disabled
                }""")
            page.evaluate("showQuote(true)")
            page.wait_for_function("!history.state?.ne3xsSheet")
            assert not page.is_visible("dialog") and page.inner_text("#price")=="無料枠"
            assert page.input_value("#composer textarea")==text
        assert not errors, errors
        page.close()
    print("PASS server quote refresh, wallet, review and shortage in UTC and Tokyo")


def check_archive(browser):
    """An archived reply has no live actions. Clearing it must release the active ID."""
    page, errors = load(browser, (root / "ui.js").read_text() + """
    window.archiveTest=async()=>{
      const rows=feedTest(1), list=$("#feed .answerStream");
      // Same nodes and zero balance: only live status changes the menu.
      for(const live of [true,false,true]){
        updateAnswers(list,{rows,live,award:false});
        if(!!list.querySelector(".more")!==live)throw Error("reply actions, live="+live);
      }
      archive=[{...data.prompts[0],replies:rows}];
      data.prompts=[];data.replies=[];render();
      if(!$("#feed .replyText") || $("#feed .response .more"))throw Error("archived reply menu");
      await action("clear");
      if(active || archive.length || $("#composer").hidden)throw Error("stale archive selection");
      draft.value="新しい下書き";
      draft.dispatchEvent(new Event("input"));
      await sync(true,{...data,events:[]});
      if(offline || draft.value!=="新しい下書き")throw Error("draft lost on sync");
    };
    """)
    page.once("dialog", lambda dialog: dialog.accept())
    page.evaluate("archiveTest()")
    assert not errors, errors
    page.close()
    print("PASS archive actions, live restoration, draft after clear")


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


def check_v121(browser):
    page, errors = load(browser, (root / "ui.js").read_text() + """
    window.shortfallTest=(english=false)=>{
      en=english; scope="fixture"; mode="ask"; active="";
      data={local:scope,mode,fee:3,balance:1e6,history:[],prompts:[],replies:[]};
      cfg.priority=0;render();
    };
    window.noticeTest=notice;
    window.localeFixture=()=>{
      scope="fixture";mode="ask";active="";
      data={local:scope,mode,fee:3,balance:0,history:[],replies:[],
        prompts:[{id:"p",body:"other",context:"[]",created:serverSeconds(),expires:serverSeconds()+3600,kind:"adaptive"}]};
      render();displayLanguage("en");
    }
    """)
    for width,height in ((844,390),(568,320),(320,568),(390,844),(1280,800)):
        page.set_viewport_size({"width":width,"height":height})
        for english in (False,True):
            page.evaluate("shortfallTest",english)
            assert page.locator("#price").evaluate("e=>e.offsetHeight>=44 && e.offsetWidth>=44")
            assert page.locator("#boostReason").is_visible()
            assert "4 EMP" in page.locator("#boostReason").text_content()
            page.locator("#composer textarea").focus()
            page.keyboard.press("Tab")
            page.keyboard.press("Shift+Tab")
            assert page.locator("#composer textarea").evaluate("e=>getComputedStyle(e).outlineStyle==='solid'")
            page.evaluate("noticeTest('Test status')")
            assert page.evaluate("""()=>{
              const r=document.querySelector("output").getBoundingClientRect();
              const n=document.querySelector("#note").getBoundingClientRect();
              return r.bottom<=n.top+1 && document.documentElement.scrollWidth<=innerWidth+1
            }""")
            assert page.evaluate("""()=>{
              const s=document.querySelector("#scroll");s.scrollTop=s.scrollHeight;
              const c=document.querySelector("#composer").getBoundingClientRect();
              const f=s.getBoundingClientRect();
              const r=document.querySelector("#earnRow button").getBoundingClientRect();
              return c.bottom<=f.bottom+1 && r.bottom<=f.bottom+1 && r.top>=f.top-1
            }"""), (width,height,english)
            page.evaluate("document.querySelector('output').hidden=true")
    page.evaluate("localeFixture()")
    assert "unread" in page.locator(".arrivalStatus").text_content()
    assert not errors, errors
    page.close()
    print("PASS v121 short viewport, scrolling, price, boost, focus, notice, locale")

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
    check_arrivals(browser)
    check_archive(browser)
    check_quotes(browser)
    check_toolbar(browser)
    check_v121(browser)
    if len(sys.argv) > 1:
        measure(browser, Path(sys.argv[1]))
    browser.close()
