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
    /data-guest|rel="(?:preload|stylesheet)"|\/favicon\.ico|\/crystal\.png/,
  );
  assert(!html.includes(token) && !html.includes(u));
  const asset = script(html),
    res = await get(asset, { cookie }),
    app = await res.text();
  assert.equal(asset, "/client-" + hash(app) + ".js");
  assert.match(res.headers.get("Cache-Control"), /public, .*immutable/);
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
    3,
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
  assert.equal(script(second), asset);
  assert(!second.includes(nonce));
  assert.equal(await (await get(asset)).text(), app);
  assert.equal(await (await get(asset, {}, "HEAD")).text(), "");
  const anon = await get("/"),
    guest = await anon.text();
  assert.match(guest, /data-guest/);
  assert.equal(
    anon.headers.get("Permissions-Policy"),
    page.headers.get("Permissions-Policy"),
  );
  const js = await (await get(script(guest))).text();
  assert(app.endsWith(js));
  const stylePath = guest.match(/href="(\/style\.css\?v=[0-9a-f]{64})"/)[1];
  const css = await (await get(stylePath)).text();
  const png = Buffer.from(await (await get("/crystal.png")).arrayBuffer());
  const icon = Buffer.from(await (await get("/favicon.ico")).arrayBuffer());
  assert(
    html.includes(
      'href="data:image/x-icon;base64,' + icon.toString("base64") + '"',
    ),
  );
  const styled = css.replaceAll(
    "/crystal.png",
    "data:image/png;base64," + png.toString("base64"),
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
    element = {},
    sheets = [],
    imports = [];
  const document = {
    head: { append: (s) => sheets.push(s.textContent) },
    createElement: (name) => {
      assert.equal(name, "style");
      return {};
    },
    documentElement: root,
    currentScript: { previousElementSibling: element },
  };
  let timeout;
  const boot = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  const setup = () =>
    runInNewContext(boot.replace("await import(", "await load("), {
      document,
      setTimeout: (f) => {
        timeout = f;
      },
      load: (p) => imports.push(p),
      fetch: (p) => {
        assert.equal(p, stylePath);
        return get(p);
      },
    });
  setup();
  assert.equal(root.hidden, true);
  runInNewContext(app.slice(0, -js.length), { document });
  assert.deepEqual(sheets, [styled]);
  assert.equal(root.hidden, false);
  assert.deepEqual(imports, []);
  setup();
  await element.onerror();
  assert.equal(root.hidden, false);
  assert.deepEqual(sheets, [styled, css]);
  assert.deepEqual(imports, [script(guest)]);
  setup();
  timeout();
  assert.equal(root.hidden, false);
  console.log({
    coldHits: 3,
    htmlGzip: gzipSync(html).length,
    moduleGzip: gzipSync(app).length,
  });
});
