/// <reference types="vite/client" />
import {snapshot} from "../nexus/snapshot.mjs";
import { notices } from "../nexus/notice.mjs";
export { Notice } from "../nexus/notice.mjs";
import { continuous, measureBinding } from "../nexus/diagnostic.mjs";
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
import html from "../nexus/index.html?raw";
import clientSource, { app, version as scriptVersion } from "../nexus/ui.js?raw&ne3xs";
import crystal from "../nexus/crystal.png?inline";
import css, { version as styleVersion } from "../nexus/style.css?raw&ne3xs";
import { favicon, share } from "../nexus/links.mjs";

// These responses are identical for every request. The image is separate
// from the browser bundle and is decoded only when a crawler asks for it.
// Only the three build-time images can enter this cache. Never cache a
// Response, request, stream, or user attachment across requests.
const decodedImages = new Map<string, Uint8Array<ArrayBuffer>>();
function imageBytes(path: string, data: string) {
  let bytes = decodedImages.get(path);
  if (!bytes) {
    bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    decodedImages.set(path, bytes);
  }
  return bytes;
}
const crystalData = crystal.split(",")[1];
function publicFile(path: string, head: boolean) {
  function file(type: string, data: string, binary = false) {
    return new Response(
      head
        ? null
        : binary
          ? imageBytes(path, data)
          : data,
      {
        headers: {
          "Content-Type": type,
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Strict-Transport-Security": "max-age=31536000",
          "Content-Security-Policy":
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        },
      },
    );
  }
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
const guest = html.replace("/style.css", stylePath).replace("/ui.js", bundlePath)
  .replace('<body class="guest">', '<body class="guest" data-guest>');

// Only static bytes go in the module. The original stylesheet and script
// remain available if loading the combined module fails. Reveal the shell
// even if recovery stalls, and never retry a module that began executing.
const signed = html
  .replace('href="/favicon.ico"', 'href="data:image/x-icon;base64,' + favicon + '"')
  .replace('<link rel="preload" href="/crystal.png" as="image" />', "")
  .replace('<link rel="stylesheet" href="/style.css" />', "")
  .replace('<script nonce="NONCE" type="module" src="/ui.js"></script>', `<script nonce="NONCE" type="module" blocking="render" src="${appPath}"></script>
    <script nonce="NONCE">{
      const root=document.documentElement;
      root.hidden=true;
      setTimeout(()=>root.hidden=false,5000);
      document.currentScript.previousElementSibling.onerror=async()=>{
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
    }</script>`);
const signedStyles = `'sha256-${app.style}' 'sha256-${app.fallback}'`;

const worker = {
  async fetch(
    request: Request,
    env: Cloudflare.Env,
    execution?: ExecutionContext,
  ) {
    const url = new URL(request.url),
      path = url.pathname;
    if(path==="/api/maintenance/v64" && request.method==="GET")return snapshot(request,env);
    const channel=path==="/api/live"?"socket":path.startsWith("/api/")?"http":"assets";
    // Only a trusted test runtime can supply this binding. Never trust a client run ID.
    const observer = Reflect.get(env,"NE3XS_TEST_OBSERVER");
    const source = env.DB;
    const scoped = typeof observer==="function"
      ? measureBinding(source,channel,(m:{rows_read?:number,rows_written?:number})=>observer(channel,m?.rows_read,m?.rows_written)).DB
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
    // Wake local socket subscribers for fallback HTTP writes as well.
    if(request.method==="POST" && !runtime.notices && !runtime.hub && !runtime.feed)
      Object.assign(runtime,{notices:localHints(db.routingScope ?? db)});
    const head=request.method==="HEAD";
    const cookiePresent = path === "/" && /(?:^|; *)__Host-ne3xs=[a-f0-9-]+/.test(
      request.headers.get("cookie") || "",
    );
    const response =
      path === bundlePath || path === appPath
        ? new Response(head ? null : path === appPath ? appSource : clientSource, {
            headers: { "Content-Type": "text/javascript;charset=utf-8" },
          })
        : path.startsWith("/api/")
          ? await api(request, runtime)
          : path === "/"
            ? new Response(
                head ? null : (cookiePresent ? signed : guest).replaceAll("NONCE", nonce),
                {
                  headers: { "Content-Type": "text/html;charset=utf-8" },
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
                  ? new Response(head ? null : css, {
                      headers: { "Content-Type": "text/css;charset=utf-8" },
                    })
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
    if (path.startsWith("/api/") && !response.ok) response.headers.set("X-Ne3xs-Origin","worker");
    return response;
  },
};
export default worker;
