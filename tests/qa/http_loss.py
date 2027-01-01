"""Drop three completed reads on the isolated release fixture, between Worker and tab."""
import time
from playwright.sync_api import expect
from local_fetch import fetch_local


def exercise_loss(page, register, control):
    a, b = page(0, 375, 812), page(1, 1280, 800)
    for i, p in enumerate([a, b]):
        assert p.evaluate('typeof window.WebSocket') == 'undefined'
        register(p, i == 0)
        expect(p.locator('body')).to_have_attribute("data-mode", "answer" if i else "ask")
    question = "同期が戻ったときの表示を確認"
    answer = "送信は一度だけ"
    a.fill("#composer textarea", question)
    a.click("#send")
    expect(b.locator("#quickQuestion")).to_have_text(question, timeout=15000)
    times, codes = [], []

    def interrupt(route):
        if len(times) >= 4:
            return route.continue_()
        times.append(time.monotonic())
        res = fetch_local(route)
        codes.append(res.status)
        if len(times) in (1, 3):
            return route.abort("connectionclosed")
        if len(times) == 2:
            return route.fulfill(status=200, content_type="application/json", body='{"replies":[')
        return route.fulfill(response=res)

    a.route("**/api/sync/events?*", interrupt)
    b.fill("#quick textarea", answer)
    b.click("#quick button[type=submit]")
    expect(a.locator(".answerStream .replyText")).to_have_text(answer, timeout=20000)
    for _ in range(36):
        a.wait_for_timeout(180)
        row = control("audit")
        if row["rewards"]:
            break
    assert codes == [200]*4, codes
    assert row["prompts"] == row["answers"] == row["rewards"] == row["uniqueRewards"] == 1
    assert row["net"] == 0 and row["low"] >= 0
    signals = a.evaluate("window.ne3xsLimits()")
    assert all(set(x) == {"at","kind","value","hidden"} for x in signals)
    kinds = [x["kind"] for x in signals]
    assert kinds.count("sync-before-headers") == 2 and kinds.count("sync-invalid-json") == 1, kinds
    assert any(x["kind"] == "sync-restored" and x["value"] == 3 for x in signals)
    print("Recovered after three lost reads", [round(x-times[0], 3) for x in times], codes, row)
