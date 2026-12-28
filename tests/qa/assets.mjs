// Usage from a built checkout: node tests/qa/assets.mjs ../previous-checkout
// Compare warmed Worker responses locally. No live requests or account data.
import { database } from "../db.mjs";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

assert(process.argv[2], "Give the path of the previous built checkout");
const routes = ["/share.jpg", "/crystal.png", "/favicon.ico", "/"];
const variants = [];
for (const dir of [process.argv[2], "."]) {
  const DB = database();
  const worker = (await import(pathToFileURL(resolve(dir, "dist/server/index.js")))).default;
  async function request(path) {
    const page = await worker.fetch(new Request("https://ne3xs.com" + path), {DB});
    assert.equal(page.status, 200);
    return Buffer.from(await page.arrayBuffer());
  }
  const html = (await request("/")).toString();
  for (const path of [
    html.match(/src="(\/client-\w+\.js)"/)[1],
    html.match(/href="(\/style\.css\?v=[0-9a-f]{64})"/)[1],
  ]) {
    const bytes = await request(path);
    if(dir==="."){
      const head=await worker.fetch(new Request("https://ne3xs.com"+path,{method:"HEAD"}),{DB});
      assert.equal(head.status,200);
      assert.equal((await head.arrayBuffer()).byteLength,0);
      assert.match(head.headers.get("Cache-Control"),/immutable/);
    }
    console.log(dir, path, bytes.length, gzipSync(bytes).length);
  }
  const samples = new Map();
  for (const route of routes) {
    const bytes = await request(route);
    if (variants.length && route !== "/")
      assert.deepEqual(bytes, variants[0].samples.get(route).bytes);
    samples.set(route, {bytes, ms: []});
  }
  variants.push({dir, request, samples});
}
for (let i = 0; i < 31; i++) {
  for (const {request, samples} of variants.reverse()) {
    for (const route of routes) {
      const start = performance.now();
      for (let k = 0; k < 4; k++) await request(route);
      samples.get(route).ms.push((performance.now() - start) / 4);
    }
  }
}
for (const {dir, samples} of variants) {
  for (const [route, {bytes, ms}] of samples) {
    ms.sort((a,b) => a-b);
    console.log(dir, route, bytes.length, ms[15].toFixed(3), ms[29].toFixed(3));
  }
}
