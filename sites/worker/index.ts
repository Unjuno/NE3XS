import { meter } from "../nexus/economy.mjs";
import { socket } from "../nexus/socket.mjs";
import contextSource from "../nexus/context.mjs?raw";
import mediaSource from "../nexus/media.mjs?raw";
import { api } from "../nexus/api.mjs";
import html from "../nexus/index.html?raw";
import js from "../nexus/ui.js?raw";
import css from "../nexus/style.css?raw";
export default {
  async fetch(request: Request, env: Cloudflare.Env) {
    const url = new URL(request.url),
      path = url.pathname;
    const nonce = crypto.randomUUID().replaceAll("-", "");
    let pressure;
    try {
      pressure = await meter(env.DB);
    } catch {
      return new Response(JSON.stringify({ error: "UNAVAILABLE" }), {
        status: 503,
      });
    }
    const runtime = {
      DB: env.DB,
      pressure,
      FF_EMP_MUTATIONS_PAUSED: Reflect.get(env, "FF_EMP_MUTATIONS_PAUSED"),
      ADMIN_BOOTSTRAP_RECOVERY_TOKEN: Reflect.get(
        env,
        "ADMIN_BOOTSTRAP_RECOVERY_TOKEN",
      ),
    };
    if (path === "/api/live") return socket(request, runtime);
    const response = path.startsWith("/api/")
      ? await api(request, runtime)
      : path === "/"
        ? new Response(html.replaceAll("NONCE", nonce), {
            headers: { "Content-Type": "text/html;charset=utf-8" },
          })
        : path === "/media.mjs" || path === "/context.mjs"
          ? new Response(
              path === "/context.mjs" ? contextSource : mediaSource,
              {
                headers: { "Content-Type": "text/javascript;charset=utf-8" },
              },
            )
          : path === "/ui.js"
            ? new Response(js, {
                headers: { "Content-Type": "text/javascript;charset=utf-8" },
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
      ["/style.css", "/context.mjs", "/media.mjs", "/ui.js"].includes(path)
        ? "private, max-age=300"
        : "no-store",
    );
    return response;
  },
};
