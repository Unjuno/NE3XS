"""Verify device persistence independently of network availability."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROME", "/tmp/chromium"),
        args=["--no-sandbox","--disable-gpu","--no-zygote","--single-process"])
    page = browser.new_page()
    def serve(route):
        if route.request.url.endswith("/media.mjs"):
            route.fulfill(body=Path("nexus/media.mjs").read_text(),content_type="text/javascript")
        else:
            route.fulfill(body="<html></html>",content_type="text/html")
    page.route("**/*",serve)
    page.goto("https://local.ne3xs.test/")
    name, expected = page.evaluate("""async()=>{
        const lib=await import('/media.mjs')
        const data=Uint8Array.from({length:1048576},(_,i)=>i%251)
        const hash=await lib.digest(data)
        const frames=[]
        for await (const packet of lib.frames(data,"opfs")) frames.push(packet)
        const save=async packets=>lib.persistVerified(await lib.receive(packets,"opfs",hash,data.length,true))
        const file=await save(frames)
        new Uint8Array(frames[0])[16]^=1
        try {await save(frames);throw Error("accepted corrupt data")}
        catch(e){if(e.message!=="Integrity failure")throw e}
        return [file.name,Array.from(hash)]
    }""")
    page.reload()
    actual=page.evaluate("""async name=>{
        const lib=await import('/media.mjs')
        const root=await navigator.storage.getDirectory()
        const names=[]
        for await(const key of root.keys()) names.push(key)
        if(names.length!==1||names[0]!==name)throw Error("extra file")
        const file=await (await root.getFileHandle(name)).getFile()
        const result=Array.from(await lib.digest(await file.arrayBuffer()))
        await root.removeEntry(name)
        return result
    }""",name)
    assert actual == expected
    print("PASS Chromium OPFS 1 MiB SHA-256 after reload, rejected corrupt file, removed test file")
    browser.close()
