import { database } from "./db.mjs";
import { createHash } from "node:crypto";
import worker from "../dist/server/index.js";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const DB = database(),
  origin = "https://ne3xs.com";
const fetchPage = (path, method = "GET", cookie = "") =>
  worker.fetch(new Request(origin + path, { method, headers: { cookie } }), {
    DB,
  });
const guest = await fetchPage("/");
const html = await guest.text();
assert.match(html, /<body[^>]*data-guest/);
assert.match(
  html,
  /property="og:image" content="https:\/\/ne3xs\.com\/share\.jpg(?:\?v=[a-zA-Z0-9_-]+)?"/,
);
assert.match(html, /rel="canonical" href="https:\/\/ne3xs.com\/"/);
assert.equal(guest.headers.get("cache-control"), "no-store");
const user = await fetchPage("/", "GET", "__Host-ne3xs=abcd");
// Signed-in HTML embeds the same JS that reads the guest attribute.
assert.doesNotMatch(await user.text(), /<body[^>]*data-guest/);
for (const [path, type] of [
  ["/favicon.ico", "image/x-icon"],
  ["/share.jpg", "image/jpeg"],
  ["/crystal.png", "image/png"],
  ["/robots.txt", "text/plain"],
  ["/sitemap.xml", "application/xml"],
]) {
  const res = await fetchPage(path);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type").split(";")[0], type);
  assert.equal(res.headers.get("Set-Cookie"), null);
  assert.match(res.headers.get("Cache-Control"), /public/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual(
    bytes,
    Buffer.from(
      await (await fetchPage(path, "GET", "__Host-ne3xs=abcd")).arrayBuffer(),
    ),
  );
  if (path === "/crystal.png") assert.equal(bytes.readUInt32BE(), 0x89504e47);
  if (path === "/share.jpg") assert.equal(bytes.readUInt16BE(), 0xffd8);
  if (path === "/favicon.ico") assert.equal(bytes.readUInt16LE(2), 1);
  if (path === "/sitemap.xml")
    assert.deepEqual(
      [...bytes.toString().matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]),
      [origin + "/"],
    );
  if (path === "/robots.txt")
    assert.match(bytes.toString(), /Disallow: \/api\//);
  const head = await fetchPage(path, "HEAD");
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
}
const script = html.match(/src="(\/client-[0-9a-f]+.js)"/)[1];
const code = await (await fetchPage(script)).text();
assert(!code.includes("/9j/4AAQ"));
assert.equal((await fetchPage("/missing")).status, 404);
console.log(
  "PASS five cacheable public resources, only homepage in sitemap, no dynamic content, preview excluded from client JS",
);
const style = html.match(/href="(\/style\.css\?v=[0-9a-f]{64})"/)[1];
for (const path of [script, style]) {
  const anon=await fetchPage(path), signed=await fetchPage(path,"GET","__Host-ne3xs=abcd");
  assert.equal(anon.status,200);
  assert.match(signed.headers.get("Cache-Control"),/^public, .*immutable/);
  assert.equal(signed.headers.get("Set-Cookie"),null);
  const bytes = Buffer.from(await anon.arrayBuffer());
  assert.deepEqual(bytes, Buffer.from(await signed.arrayBuffer()));
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.equal(path, path === script ? "/client-" + digest + ".js" : "/style.css?v=" + digest);
}
assert.doesNotMatch((await fetchPage("/style.css?v=old")).headers.get("Cache-Control"), /immutable/);
assert.equal((await fetchPage("/api/sync/events")).headers.get("Cache-Control"),"no-store");
console.log("PASS versioned assets identical; API remains no-store");

const {brotliDecompressSync,gzipSync}=await import("node:zlib");
const image=html.match(/href="(\/crystal-[0-9a-f]{20}\.webp)"/)[1];
const crystal=await fetchPage(image);
assert.equal(crystal.headers.get("Content-Type"),"image/webp");
assert.match(crystal.headers.get("Cache-Control"),/immutable/);
assert.equal(crystal.headers.get("Set-Cookie"),null);
assert((await (await fetchPage(style)).text()).includes(image));
for (const path of [script,style]){
  const canonical=Buffer.from(await (await fetchPage(path)).arrayBuffer());
  for(const [accept,br] of [["gzip, br",true],["br",true],["gzip",false],["br;q=0, gzip",false],["identity",false]]){
    const get=method=>worker.fetch(new Request(origin+path,{method,headers:{"Accept-Encoding":accept}}),{DB});
    const r=await get("GET"), head=await get("HEAD");
    for(const response of [r,head]){
      assert.equal(response.headers.get("Vary"),"Accept-Encoding");
      assert.equal(response.headers.get("Content-Encoding"),br?"br":null);
      assert.equal(response.headers.get("Set-Cookie"),null);
      assert.match(response.headers.get("Cache-Control"),/immutable/);
    }
    const bytes=Buffer.from(await r.arrayBuffer());
    assert.deepEqual(br?brotliDecompressSync(bytes):bytes,canonical);
    assert.equal((await head.arrayBuffer()).byteLength,0);
    if(accept==="br"){
      assert(bytes.length<gzipSync(canonical).length);
      console.log({path,raw:canonical.length,gzip:gzipSync(canonical).length,br:bytes.length});
    }
  }
}
const sourceId=JSON.parse(readFileSync("release.json")).sha256;
const releasePage=await fetchPage("/");
assert.equal(releasePage.headers.get("X-NE3XS-Source"),sourceId);
assert.ok((await releasePage.text()).includes('name="ne3xs-source" content="'+sourceId+'"'));
