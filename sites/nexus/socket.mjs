import { api } from "./api.mjs";
// Same authentication, revocation, visibility checks and rate limits as HTTPS.
// No arbitrary URL, mutations, client cookie or user-supplied headers.
export async function socket(req, env) {
  const url = new URL(req.url);
  if (
    typeof WebSocketPair === "undefined" ||
    req.method !== "GET" ||
    req.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
    req.headers.get("Origin") !== url.origin ||
    env.pressure >= 2
  )
    return new Response(null, { status: 403 });
  const headers = new Headers(req.headers);
  headers.delete("Upgrade");
  headers.delete("Connection");
  headers.set("X-NE3XS-Client", "1");
  const read = (path) =>
    api(new Request(url.origin + "/api/" + path, { headers }), env);
  if (!(await read("live/check")).ok)
    return new Response(null, { status: 401 });
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  const end = Date.now() + 600000;
  let pending = 0;
  server.addEventListener("message", async ({ data }) => {
    try {
      if (
        typeof data !== "string" ||
        data.length > 160 ||
        Date.now() > end ||
        pending >= 2
      )
        return server.close(1000, "renew");
      const [key, path] = JSON.parse(data);
      if (
        !Number.isSafeInteger(key) ||
        typeof path !== "string" ||
        !/^(sync\/events\?cursor=\d{1,18}|rtc\/list\?p=[a-f0-9-]{36})$/.test(
          path,
        )
      )
        return server.close(1008, "invalid");
      pending++;
      const response = await read(path);
      server.send(
        JSON.stringify([key, response.status, await response.json()]),
      );
      if (response.status === 401 || response.status === 429)
        server.close(1000, "pause");
    } catch {
      try {
        server.close(1011, "retry");
      } catch {}
    } finally {
      pending--;
    }
  });
  return new Response(null, { status: 101, webSocket: client });
}
