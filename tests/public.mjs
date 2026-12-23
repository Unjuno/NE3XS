import { database } from "./db.mjs";
import worker from "../dist/worker.mjs";
import assert from "node:assert/strict";
const DB = database(),
  origin = "https://ne3xs.com";
const fetchPage = (path, method = "GET", cookie = "") =>
  worker.fetch(new Request(origin + path, { method, headers: { cookie } }), {
    DB,
  });
const guest = await fetchPage("/");
const html = await guest.text();
assert.match(html, /data-guest/);
assert.match(
  html,
  /property="og:image" content="https:\/\/ne3xs.com\/share.jpg"/,
);
assert.match(html, /rel="canonical" href="https:\/\/ne3xs.com\/"/);
assert.equal(guest.headers.get("cache-control"), "no-store");
const user = await fetchPage("/", "GET", "__Host-ne3xs=abcd");
assert.doesNotMatch(await user.text(), /data-guest/);
for (const [path, type] of [
  ["/favicon.ico", "image/x-icon"],
  ["/share.jpg", "image/jpeg"],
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
  "PASS four cacheable public resources, only homepage in sitemap, no dynamic content, preview excluded from client JS",
);
for (const path of [script, "/style.css?v="+script.slice(8,-3)]) {
  const anon=await fetchPage(path), signed=await fetchPage(path,"GET","__Host-ne3xs=abcd");
  assert.equal(anon.status,200);
  assert.match(signed.headers.get("Cache-Control"),/^public, .*immutable/);
  assert.equal(signed.headers.get("Set-Cookie"),null);
  assert.equal(await anon.text(),await signed.text());
}
assert.equal((await fetchPage("/api/sync/events")).headers.get("Cache-Control"),"no-store");
console.log("PASS versioned assets identical; API remains no-store");
