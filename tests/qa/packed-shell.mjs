// npm run build && node --test tests/qa/packed-shell.mjs
// Compiled local Worker and synthetic sessions. The boot script is tested
// against a small DOM adapter, not a browser rendering or HTTP cache test.
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { test } from "node:test";
import { once, on } from "node:events";
import WebSocket from "ws";
import { workerFixture } from "./worker-fixture.mjs";
import { checkpoint, migrateD1 } from "./schema.mjs";

const hash = (value, encoding = "hex") =>
  createHash("sha256").update(value).digest(encoding);
const script = (html) => html.match(/src="(\/client-[0-9a-f]{64}\.js)"/)[1];

test("signed-in shell pins both styles and caches one session-independent module", async (t) => {
  const { mf, db } = await workerFixture(checkpoint);
  t.after(() => mf.dispose());
  await migrateD1(db);
  const u = uuid(),
    token = uuid(),
    cookie = "__Host-ne3xs=" + token;
  await db.batch([
    db
      .prepare(
        "insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,'answer',unixepoch())",
      )
      .bind(u),
    db
      .prepare("insert into sessions values(?,?,unixepoch()+600)")
      .bind(hash(token), u),
  ]);
  const base = await mf.ready;
  const get = async (path, headers = {}, method = "GET") => {
    const r = await mf.dispatchFetch(new URL(path, base).href, {
      method,
      headers,
    });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("set-cookie"), null);
    return r;
  };
  const page = await get("/", { cookie }),
    html = await page.text();
  const csp = page.headers.get("Content-Security-Policy");
  assert.equal(page.headers.get("Cache-Control"), "no-store");
  const nonce = csp.match(/'nonce-([0-9a-f]{32})'/)[1];
  assert.equal((html.match(/<script\b/g) ?? []).length, 2);
  assert.equal(html.split('nonce="' + nonce + '"').length, 3);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.doesNotMatch(
    html,
    /<body[^>]*data-guest|rel="(?:preload|stylesheet)"|\/favicon\.ico|\/crystal\.png/,
  );
  assert(!html.includes(token) && !html.includes(u));
  const app = html.match(
    /<script nonce="[^"]+" type="module" blocking="render">([\s\S]*?)<\/script>/,
  )[1];
  assert.doesNotMatch(html, /<script[^>]* src=/);
  assert.doesNotMatch(app, /<\/?script|<!--/i);
  const asset = "/client-" + hash(app) + ".js";
  const ws = new WebSocket(
    new URL("/api/live?q=1&ui=simple", base).href.replace(/^http/, "ws"),
    { headers: { cookie, Origin: base.origin } },
  );
  t.after(() => ws.terminate());
  await once(ws, "open");
  const frames = on(ws, "message", { signal: AbortSignal.timeout(5000) });
  ws.send(JSON.stringify([1, 0, 0]));
  let first;
  for await (const [data] of frames) {
    first = JSON.parse(data);
    if (first[0] === 1) break;
  }
  assert.equal(first[1], 200);
  assert.equal(first[2].full.mode, "answer");
  ws.close();
  assert.equal(
    (await db.prepare("select sum(hits) n from request_meter").first()).n,
    2,
  );
  assert.equal(
    (
      await db
        .prepare("select sum(n) n from limits where k like '%:r%'")
        .first()
    ).n,
    1,
  );
  const second = await (
    await get("/", { cookie: "__Host-ne3xs=" + uuid() })
  ).text();
  assert(second.includes(app));
  assert(!second.includes(nonce));
  const immutable = await get(asset);
  assert.equal(await immutable.text(), app);
  assert.match(immutable.headers.get("Cache-Control"), /public, .*immutable/);
  assert.equal(await (await get(asset, {}, "HEAD")).text(), "");
  const anon = await get("/"),
    guest = await anon.text();
  assert.match(guest, /<body[^>]*data-guest/);
  assert.equal(
    anon.headers.get("Permissions-Policy"),
    page.headers.get("Permissions-Policy"),
  );
  const js = await (await get(script(guest))).text();
  assert(app.endsWith(js));
  const stylePath = guest.match(/href="(\/style\.css\?v=[0-9a-f]{64})"/)[1];
  const css = await (await get(stylePath)).text();
  const art = guest.match(/href="(\/crystal-[0-9a-f]{20}\.webp)"/)[1];
  assert(css.includes(art));
  const image = await get(art);
  assert.equal(image.headers.get("Content-Type"),"image/webp");
  assert.match(image.headers.get("Cache-Control"),/immutable/);
  const webp = Buffer.from(await image.arrayBuffer());
  assert.equal(webp.toString("ascii",8,12),"WEBP");
  assert(webp.length < (await (await get("/crystal.png")).arrayBuffer()).byteLength);
  const icon = Buffer.from(await (await get("/favicon.ico")).arrayBuffer());
  assert(
    html.includes(
      'href="data:image/x-icon;base64,' + icon.toString("base64") + '"',
    ),
  );
  const styled = css.replaceAll(
    art,
    "data:image/webp;base64," + webp.toString("base64"),
  );
  assert.equal(
    csp.match(/style-src [^;]+/)[0],
    "style-src 'sha256-" +
      hash(styled, "base64") +
      "' 'sha256-" +
      hash(css, "base64") +
      "'",
  );
  const root = {},
    sheets = [],
    scripts = [],
    imports = [];
  let saved, ready, timeout;
  const document = {
    head: {
      append: (s) => {
        if (s.tag === "style") sheets.push(s.textContent);
        else if (s.tag === "script") scripts.push(s);
        else assert.fail(s.tag);
      },
    },
    createElement: (tag) => ({ tag }),
    documentElement: root,
    currentScript: { previousElementSibling: { textContent: app }, nonce },
    addEventListener: (type, fn, opts) => {
      assert.equal(type, "DOMContentLoaded");
      assert(opts.once);
      ready = fn;
    },
  };
  const cache = {
    async put(key, r) {
      assert.equal(key, "/client.js");
      saved = await r.text();
    },
    async match(key) {
      assert.equal(key, "/client.js");
      return saved === undefined ? undefined : new Response(saved);
    },
  };
  const env = {
    document,
    crypto,
    TextEncoder,
    Response,
    caches: {
      open: async (n) => {
        assert.equal(n, "ne3xs-shell");
        return cache;
      },
    },
    setTimeout: (fn, ms) => {
      if (ms === 5000) timeout = fn;
    },
    load: (p) => imports.push(p),
    fetch: (p) => {
      assert.equal(p, stylePath);
      return get(p);
    },
  };
  const bootstrap = (h) =>
    h
      .match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]
      .replace("await import(", "await load(");
  await runInNewContext(bootstrap(html), { ...env, caches: undefined });
  assert.equal(document.cookie, undefined);
  // A denied cache write must leave the cold path eligible next time.
  await runInNewContext(bootstrap(html), {
    ...env,
    caches: {
      open: async () => ({
        put: async () => {
          throw Error("no space");
        },
      }),
    },
  });
  assert.equal(document.cookie, undefined);
  await runInNewContext(bootstrap(html), env);
  assert.equal(saved, app);
  assert.equal(
    document.cookie,
    "__Host-ne3xs-shell=" +
      hash(app).slice(0, 16) +
      "; Secure; Path=/; SameSite=Lax; Max-Age=2592000",
  );
  const hint = document.cookie.split(";")[0];
  assert.equal(root.hidden, true);
  runInNewContext(app.slice(0, -js.length), { document });
  assert.deepEqual(sheets, [styled]);
  assert.equal(root.hidden, false);
  const warm = await get("/", { cookie: cookie + "; " + hint });
  const warmHTML = await warm.text();
  assert.equal(warm.headers.get("Cache-Control"), "no-store");
  assert(!warmHTML.includes(app));
  assert(!warmHTML.includes(token));
  assert(!warmHTML.includes(nonce));
  const warmNonce = warm.headers
    .get("Content-Security-Policy")
    .match(/'nonce-([0-9a-f]{32})'/)[1];
  assert.equal(
    warm.headers.get("Content-Security-Policy").replace(warmNonce, nonce),
    csp,
  );
  assert(warmHTML.includes('nonce="' + warmNonce + '"'));
  assert.match(
    await (await get("/", { cookie: hint })).text(),
    /<body[^>]*data-guest/,
  );
  assert(
    (
      await (await get("/", { cookie: cookie + "; " + hint + "bad" })).text()
    ).includes(app),
  );
  document.currentScript = { nonce: warmNonce };
  const start = async (extra = {}) => {
    ready = null;
    runInNewContext(bootstrap(warmHTML), { ...env, ...extra });
    assert.equal(root.hidden, true);
    await ready();
    assert.equal(scripts.length, 1);
    const script = scripts.pop();
    assert.equal(script.type, "module");
    assert.equal(script.nonce, warmNonce);
    return script;
  };
  const fromCache = await start();
  assert.equal(fromCache.textContent, app);
  assert.equal(fromCache.src, undefined);
  assert(!fromCache.textContent.includes(warmNonce));
  assert(!fromCache.textContent.includes(cookie));
  assert.deepEqual(imports, []);
  // Stale hints, missing Cache Storage, untrusted bytes and a stalled cache
  // must never add executable code except via the canonical fallback path.
  for (const value of [undefined, "untrusted", app + " ", js]) {
    document.cookie = hint;
    saved = value;
    const fallback = await start();
    assert.match(document.cookie, /^__Host-ne3xs-shell=; .*Max-Age=0$/);
    assert.equal(fallback.src, asset);
    assert.equal(fallback.textContent, undefined);
  }
  saved = app;
  assert.equal((await start({ caches: undefined })).src, asset);
  const fallback = await start({
    caches: { open: () => new Promise(() => {}) },
    setTimeout: (fn, ms) => {
      if (ms === 250) fn();
    },
  });
  assert.equal(fallback.src, asset);
  await fallback.onerror();
  assert.equal(root.hidden, false);
  assert.deepEqual(sheets, [styled, css]);
  assert.deepEqual(imports, [script(guest)]);
  await start();
  timeout();
  assert.equal(root.hidden, false);
  console.log({
    coldHits: 2,
    coldHTMLGzip: gzipSync(html).length,
    warmHTMLGzip: gzipSync(warmHTML).length,
    fallbackModuleGzip: gzipSync(app).length,
  });
});
