import { meter } from "../nexus/economy.mjs";
import { socket } from "../nexus/socket.mjs";
import contextSource from "../nexus/context.mjs?raw";
import mediaSource from "../nexus/media.mjs?raw";
import { api } from "../nexus/api.mjs";
import html from "../nexus/index.html?raw";
import js from "../nexus/ui.js?raw";
import css from "../nexus/style.css?raw";
import { favicon, share } from "../nexus/links.mjs";

// These responses are identical for every request. The image is separate
// from the browser bundle and is decoded only when a crawler asks for it.
function publicFile(path: string, head: boolean) {
  function file(type: string, data: string, binary = false) {
    return new Response(
      head
        ? null
        : binary
          ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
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
// One nonce-bound document. Sources are trusted build inputs, never user data.
function moduleBody(source: string, names: string) {
  return (
    "const {" +
    names +
    "}=(()=>{" +
    source.replace(/^export /gm, "") +
    "\nreturn {" +
    names +
    "}})();\n"
  );
}
const clientSource =
  moduleBody(contextSource, "planContext,levels") +
  moduleBody(mediaSource, "digest,receive,send") +
  js.replace(/^import .*;$/gm, "");
const shell = html;
let bundlePath: string | undefined;
export default {
  async fetch(
    request: Request,
    env: Cloudflare.Env,
    execution?: ExecutionContext,
  ) {
    const url = new URL(request.url),
      path = url.pathname;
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
          meter(env.DB).catch(() => console.warn("Shell meter unavailable")),
        );
      } else if (!meterInBatch) pressure = await meter(env.DB);
    } catch {
      return new Response(JSON.stringify({ error: "UNAVAILABLE" }), {
        status: 503,
      });
    }
    if (asset) return asset;
    const runtime = {
      DB: env.DB,
      pressure,
      meterInBatch,
      FF_EMP_MUTATIONS_PAUSED: Reflect.get(env, "FF_EMP_MUTATIONS_PAUSED"),
    };
    if (path === "/api/live") return socket(request, runtime);
    if (
      !bundlePath &&
      (path === "/" || path.startsWith("/client-") || path === "/style.css")
    ) {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([clientSource, css])),
      );
      bundlePath =
        "/client-" +
        Array.from(new Uint8Array(digest), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("") +
        ".js";
    }
    const response =
      path === bundlePath
        ? new Response(clientSource, {
            headers: { "Content-Type": "text/javascript;charset=utf-8" },
          })
        : path.startsWith("/api/")
          ? await api(request, runtime)
          : path === "/"
            ? new Response(
                shell
                  .replace(
                    "<body>",
                    /(?:^|; *)__Host-ne3xs=[a-f0-9-]+/.test(
                      request.headers.get("cookie") || "",
                    )
                      ? "<body>"
                      : "<body data-guest>",
                  )
                  .replace(
                    "/style.css",
                    "/style.css?v=" + bundlePath!.slice(8, -3),
                  )
                  .replace("/ui.js", bundlePath!)
                  .replaceAll("NONCE", nonce),
                {
                  headers: { "Content-Type": "text/html;charset=utf-8" },
                },
              )
            : path === "/media.mjs" || path === "/context.mjs"
              ? new Response(
                  path === "/context.mjs" ? contextSource : mediaSource,
                  {
                    headers: {
                      "Content-Type": "text/javascript;charset=utf-8",
                    },
                  },
                )
              : path === "/ui.js"
                ? new Response(js, {
                    headers: {
                      "Content-Type": "text/javascript;charset=utf-8",
                    },
                  })
                : path === "/style.css"
                  ? new Response(css, {
                      headers: { "Content-Type": "text/css;charset=utf-8" },
                    })
                  : new Response("Not found", { status: 404 });
    response.headers.set(
      "Content-Security-Policy",
      `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self'; img-src 'self' blob: data:; media-src blob:; connect-src 'self' https://ppng.io wss://${url.host}; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'`,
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
      path === bundlePath ||
        (path === "/style.css" &&
          bundlePath &&
          url.searchParams.get("v") === bundlePath.slice(8, -3))
        ? "private, max-age=31536000, immutable"
        : ["/style.css", "/context.mjs", "/media.mjs", "/ui.js"].includes(path)
          ? "private, max-age=300"
          : "no-store",
    );
    return response;
  },
};
