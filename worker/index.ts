/// <reference types="vite/client" />
import release from "../release.json";
import { notices } from "../nexus/notice.mjs";
export { Notice } from "../nexus/notice.mjs";
import { continuous, observedBinding } from "../nexus/diagnostic.mjs";
import { meter } from "../nexus/economy.mjs";
import { syncPool } from "../nexus/sync-pool.mjs";
const measuredDB = continuous();
// Only a persistent host that owns all these sockets and the same DB may
// supply this object. Ordinary request-scoped Workers use the unpooled path.
const pools = new WeakMap<object,{source:object,pool:ReturnType<typeof syncPool>}>();
function poolFor(owner:object, source:object){
  let cached=pools.get(owner);
  if(!cached || cached.source!==source){
    cached={source,pool:syncPool(measuredDB(source,"socket"))};
    pools.set(owner,cached);
  }
  return cached.pool;
}
import { socket, localHints } from "../nexus/socket.mjs";
import contextSource from "../nexus/context.mjs?raw";
import { api } from "../nexus/api.mjs";
import template from "../nexus/index.html?raw";
const html = template.replace("</head>", '<meta name="ne3xs-source" content="'+release.sha256+'"></head>');
import clientSource, { app, version as scriptVersion, compressed as scriptBr } from "../nexus/ui.js?raw&ne3xs";
import webp from "../nexus/crystal.webp?inline";
import crystal from "../nexus/crystal.png?inline";
import css, { version as styleVersion, art, compressed as styleBr } from "../nexus/style.css?raw&ne3xs";
import { favicon, share } from "../nexus/links.mjs";

// These responses are identical for every request. The image is separate
// from the browser bundle and is decoded only when a crawler asks for it.
// Only static images and two precompressed build outputs enter this cache. Never cache a
// Response, request, stream, or user attachment across requests.
const staticBytes = new Map<string, Uint8Array<ArrayBuffer>>();
function decodeStatic(path: string, data: string) {
  let bytes = staticBytes.get(path);
  if (!bytes) {
    bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    staticBytes.set(path, bytes);
  }
  return bytes;
}
const artData = webp.split(",")[1];
const crystalData = crystal.split(",")[1];
function publicFile(path: string, head: boolean) {
  function file(type: string, data: string, binary = false) {
    return new Response(
      head
        ? null
        : binary
          ? decodeStatic(path, data)
          : data,
      {
        headers: {
          "Content-Type": type,
          "Cache-Control": path === art ? "public, max-age=31536000, immutable" : "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Strict-Transport-Security": "max-age=31536000",
          "Content-Security-Policy":
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        },
      },
    );
  }
  if (path === art) return file("image/webp", artData, true);
  if (path === "/crystal.png") return file("image/png", crystalData, true);
  if (path === "/favicon.ico") return file("image/x-icon", favicon, true);
  if (path === "/share.jpg") return file("image/jpeg", share, true);
  if (path === "/robots.txt")
    return file(
      "text/plain;charset=utf-8",
      "User-agent: *\nDisallow: /api/\nSitemap: https://ne3xs.com/sitemap.xml\n",
    );
  if (path === "/sitemap.xml")
    return file(
      "application/xml;charset=utf-8",
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ne3xs.com/</loc></url></urlset>',
    );
  return null;
}
// Resolve both immutable paths at build time, including on a cold isolate.
const bundlePath = "/client-" + scriptVersion + ".js";
const stylePath = "/style.css?v=" + styleVersion;
const appPath = "/client-" + app.version + ".js";
const appSource = app.prefix + clientSource;
const guest = html.replace("/crystal.png", art).replace("/style.css", stylePath).replace("/ui.js", bundlePath)
  .replace('<body class="guest">', '<body class="guest" data-guest>');

// No account or session bytes are embedded. A cold signed-in navigation
// includes the exact public module. Publish a build hint only after the
// browser has stored its static bytes, never for a failed or blocked write.
const shell = html
  .replace('href="/favicon.ico"', 'href="data:image/x-icon;base64,' + favicon + '"')
  .replace('<link rel="preload" href="/crystal.png" as="image" />', "")
  .replace('<link rel="stylesheet" href="/style.css" />', "");
const tag = '<script nonce="NONCE" type="module" src="/ui.js"></script>';
const hint = "__Host-ne3xs-shell=" + app.version.slice(0, 16);
const hintPattern = new RegExp("(?:^|; *)" + hint + "(?:;|$)");
const cold = shell.replace(tag, `<script nonce="NONCE" type="module" blocking="render">STATIC_APP</script>
    <script nonce="NONCE">{
      const root=document.documentElement;
      root.hidden=true;
      setTimeout(()=>root.hidden=false,5000);
      const source=document.currentScript.previousElementSibling.textContent;
      (async()=>{
        const cache=await caches.open("ne3xs-shell");
        await cache.put("/client.js",new Response(source));
        document.cookie="${hint}; Secure; Path=/; SameSite=Lax; Max-Age=2592000";
      })().catch(()=>{});
    }</script>`).split("STATIC_APP");

// A build hint gives no authority to run code. Check the exact public
// module digest before insertion. On eviction, timeout or mismatch use the
// immutable external module, then the legacy stylesheet and JS on failure.
// The app can only start once. No eval, blob scripts or reusable nonces.
const warm = shell.replace(tag, `<script nonce="NONCE">{
      const root=document.documentElement, nonce=document.currentScript.nonce;
      root.hidden=true;
      setTimeout(()=>root.hidden=false,5000);
      const cached=(async()=>{
        const cache=await caches.open("ne3xs-shell");
        const source=await (await cache.match("/client.js")).text();
        const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(source));
        const hash=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
        return hash==="${app.version}" ? source : null;
      })().catch(()=>null);
      const ready=Promise.race([cached,new Promise(done=>setTimeout(()=>done(null),250))]);
      document.addEventListener("DOMContentLoaded",async()=>{
        const source=await ready;
        const script=document.createElement("script");
        script.type="module";
        script.nonce=nonce;
        if(source)script.textContent=source;
        else{
          try {document.cookie="__Host-ne3xs-shell=; Secure; Path=/; SameSite=Lax; Max-Age=0";} catch {}
          script.src="${appPath}";
          script.onerror=async()=>{
            try{
              const r=await fetch("${stylePath}");
              if(r.ok){
                const s=document.createElement("style");
                s.textContent=await r.text();
                document.head.append(s);
              }
            }finally{
              root.hidden=false;
              await import("${bundlePath}");
            }
          };
        }
        document.head.append(script);
      },{once:true});
    }</script>`);
function page(nonce: string, signed: boolean, cookie: string) {
  if (!signed) return guest.replaceAll("NONCE", nonce);
  if (hintPattern.test(cookie)) return warm.replaceAll("NONCE", nonce);
  return cold[0].replaceAll("NONCE", nonce) + appSource + cold[1].replaceAll("NONCE", nonce);
}
const signedStyles = `'sha256-${app.style}' 'sha256-${app.fallback}'`;

// Opaque identities let handlers share a timer only within the very
// same execution. Never store the context in a DB-scoped batch.
const runs = new WeakMap<ExecutionContext, object>();
function executionTag(ctx?: ExecutionContext) {
  if (!ctx) return undefined;
  if (!runs.has(ctx)) runs.set(ctx, {});
  return runs.get(ctx);
}

// Serve only the two public, content-versioned resources from prebuilt bytes.
// A proxy can normalize Accept-Encoding. Prefer the original offer if available.
function publicText(request: Request, path: string, text: string, mime: string, br: string) {
  const headers=new Headers({"Content-Type":mime+";charset=utf-8"});
  const head=request.method==="HEAD";
  if (br && (head || request.method==="GET")) {
    headers.set("Vary","Accept-Encoding");
    const offer=request.cf?.clientAcceptEncoding ?? request.headers.get("Accept-Encoding") ?? "";
    if (typeof offer==="string" && offer.split(",").some(x=>/^br(?:\s*;\s*q=1(?:\.0{0,3})?)?$/i.test(x.trim()))) {
      headers.set("Content-Encoding","br");
      return new Response(head ? null : decodeStatic(path,br),{headers,encodeBody:"manual"});
    }
  }
  return new Response(head ? null : text,{headers});
}

const worker = {
  async fetch(
    request: Request,
    env: Cloudflare.Env,
    execution?: ExecutionContext,
  ) {
    const url = new URL(request.url),
      path = url.pathname;
    if(path==="/api/maintenance/v64")return new Response(null,{status:404,headers:{"Cache-Control":"no-store"}});
    const channel=path==="/api/live"?"socket":path.startsWith("/api/")?"http":"assets";
    // Only a trusted test runtime can supply this binding. Never trust a client run ID.
    const observer = Reflect.get(env,"NE3XS_TEST_OBSERVER");
    const source = env.DB;
    const scoped = typeof observer==="function"
      ? observedBinding(source,channel,observer)
      : source;
    const owner=Reflect.get(env,"NE3XS_SYNC_OWNER");
    const pool=channel==="socket" && !observer && owner?.DB===source && source
      ? poolFor(owner,source) : undefined;
    const db = pool?.db ?? measuredDB(scoped,channel);
    const asset =
      request.method === "GET" || request.method === "HEAD"
        ? publicFile(path, request.method === "HEAD")
        : null;
    const nonce = crypto.randomUUID().replaceAll("-", "");
    // Count ordinary HTTP commands in the same DB trip as their session and
    // quota check. A socket upgrade is still counted once, never per frame.
    const meterInBatch =
      /^\/api\/(options|finish|prompt|reply|sync\/events)$/.test(path);
    let pressure = 0;
    try {
      if (
        execution?.waitUntil &&
        (asset ||
          (request.method === "GET" &&
            (path === "/" ||
              path === "/style.css" ||
              /^\/client-[a-f0-9]{64}\.js$/.test(path))))
      ) {
        // These bytes contain no account data. Never block first paint on D1.
        execution.waitUntil(
          meter(db).catch(() => console.warn("Shell meter unavailable")),
        );
      } else if (!meterInBatch && !(path==="/api/live" && request.method==="GET" && request.headers.get("Upgrade")?.toLowerCase()==="websocket" && request.headers.get("Origin")===url.origin)) pressure = await meter(db);
    } catch {
      return new Response(JSON.stringify({ error: "UNAVAILABLE", source: "storage" }), {
        headers: {"X-Ne3xs-Origin":"worker"}, status: 503,
      });
    }
    if (asset) return asset;
    const runtime = {
      DB: db,
      syncPool: pool,
      runTag: channel === "socket" ? executionTag(execution) : undefined,
      BUCKET: Reflect.get(env,"BUCKET"),
      defer: execution ? (job:Promise<unknown>)=>execution.waitUntil(job) : undefined,
      batchUpgrade: true,
      notices: notices(Reflect.get(env,"NE3XS_NOTICES"),execution),
      feed: Reflect.get(env,"NE3XS_RECOVERY_FEED"),
      hub: Reflect.get(env,"NE3XS_HUB"),
      pressure,
      meterInBatch,
      FF_EMP_MUTATIONS_PAUSED: Reflect.get(env, "FF_EMP_MUTATIONS_PAUSED"),
    };
    if (path === "/api/live") return socket(request, runtime);
    // A fallback sync can assign unanswered posts to other users too.
    // Share the recipient registry without enabling a long-poll transport.
    const canAssign = request.method === "POST" ||
      (request.method === "GET" && path === "/api/sync/events");
    if (canAssign && !runtime.notices && !runtime.hub && !runtime.feed)
      Object.assign(runtime,{notices:localHints(db.routingScope ?? db)});
    const head=request.method==="HEAD";
    const cookiePresent = path === "/" && /(?:^|; *)__Host-ne3xs=[a-f0-9-]+/.test(
      request.headers.get("cookie") || "",
    );
    const response =
      path === bundlePath || path === appPath
        ? publicText(request,path,path === appPath ? appSource : clientSource,
            "text/javascript",path === bundlePath ? scriptBr : "")
        : path.startsWith("/api/")
          ? await api(request, runtime)
          : path === "/"
            ? new Response(
                head ? null : page(nonce, cookiePresent, request.headers.get("cookie") || ""),
                {
                  headers: { "Content-Type": "text/html;charset=utf-8", "X-NE3XS-Source": release.sha256 },
                },
              )
            : path === "/context.mjs"
              ? new Response(
                  head ? null : contextSource,
                  {
                    headers: {
                      "Content-Type": "text/javascript;charset=utf-8",
                    },
                  },
                )
              : path === "/ui.js"
                ? new Response(head ? null : clientSource, {
                    headers: {
                      "Content-Type": "text/javascript;charset=utf-8",
                    },
                  })
                : path === "/style.css"
                  ? publicText(request,path,css,"text/css",url.searchParams.get("v")===styleVersion ? styleBr : "")
                  : new Response("Not found", { status: 404 });
    // Internal socket frames must never cross the HTTP boundary.
    if (!("headers" in response)) return new Response(null, {
      status: 500, headers: { "Cache-Control": "no-store" },
    });
    response.headers.set(
      "Content-Security-Policy",
      `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src ${cookiePresent ? signedStyles : "'self'"}; img-src 'self' blob: data:; media-src blob:; connect-src 'self' wss://${url.host}; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'`,
    );
    response.headers.set("Strict-Transport-Security", "max-age=31536000");
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set(
      "Permissions-Policy",
      "camera=(), microphone=(), display-capture=()",
    );
    response.headers.set(
      "Cache-Control",
      (request.method === "GET" || request.method === "HEAD") &&
      (path === bundlePath || path === appPath ||
        (path === "/style.css" &&
          url.searchParams.get("v") === styleVersion))
        ? "public, max-age=31536000, immutable"
        : ["/style.css", "/context.mjs", "/ui.js"].includes(path)
          ? "private, max-age=300"
          : "no-store",
    );
    if (path === bundlePath || path === appPath || path === "/style.css")
      response.headers.delete("Set-Cookie");
    if (path.startsWith("/api/") && !response.ok) response.headers.set("X-Ne3xs-Origin","worker");
    return response;
  },
};
export default worker;
