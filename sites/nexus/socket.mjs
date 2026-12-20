// Connection-private fingerprints only. The authorized snapshot is recomputed
// every time, even on a quiet cursor (expiry, blocks and routing may change).
const encode = new TextEncoder();
async function fingerprint(value) {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    encode.encode(JSON.stringify(value)),
  );
  return String.fromCharCode(...new Uint8Array(buf));
}
export function encoder() {
  let previous,
    version = 0;
  return async function (snapshot, base) {
    const { serverTime, events, prompts, replies, ...meta } = snapshot;
    const rows = [...prompts, ...replies];
    // For large unchanged histories do one digest instead of hundreds.
    const signature =
      rows.length > 12 ? await fingerprint([meta, prompts, replies]) : null;
    if (
      signature &&
      signature === previous?.signature &&
      base === version &&
      !events.length
    )
      return serverTime;
    const hashes = await Promise.all(rows.map(fingerprint));
    const next = {
      signature,
      local: meta.local,
      meta: await fingerprint(meta),
      hashes: new Map(rows.map((r, i) => [r.id, hashes[i]])),
      order: [prompts.map((p) => p.id), replies.map((r) => r.id)],
    };
    const old = previous;
    previous = next;
    if (!old || old.local !== meta.local || base !== version)
      return { v: ++version, full: snapshot };
    const patch = { t: serverTime };
    if (events.length) patch.e = events;
    if (old.meta !== next.meta) patch.m = meta;
    for (const [i, items] of [prompts, replies].entries()) {
      const before = old.order[i],
        indices = new Map(before.map((id, j) => [id, j]));
      const delta = items.map((r) =>
        old.hashes.get(r.id) === next.hashes.get(r.id) && indices.has(r.id)
          ? indices.get(r.id)
          : r,
      );
      if (items.length !== before.length || delta.some((v, j) => v !== j))
        patch[i ? "r" : "p"] = delta;
    }
    if (Object.keys(patch).length === 1) return serverTime;
    return { ...patch, v: ++version, b: base };
  };
}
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
  headers.delete("X-NE3XS-Revision");
  headers.set("X-NE3XS-Client", "1");
  const read = (path) =>
    api(new Request(url.origin + "/api/" + path, { headers }), env);
  if (!(await read("live/check")).ok)
    return new Response(null, { status: 401 });
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  const end = Date.now() + 600000;
  const diff = encoder();
  let reading = false;
  let pending = 0;
  server.addEventListener("message", async ({ data }) => {
    let locked = false,
      counted = false;
    try {
      if (
        typeof data !== "string" ||
        data.length > 160 ||
        Date.now() > end ||
        pending >= 2
      )
        return server.close(1000, "renew");
      const [key, path, base] = JSON.parse(data);
      if (
        !Number.isSafeInteger(key) ||
        typeof path !== "string" ||
        !/^(sync\/events\?cursor=\d{1,18}|rtc\/list\?p=[a-f0-9-]{36})$/.test(
          path,
        )
      )
        return server.close(1008, "invalid");
      const incremental =
        Number.isSafeInteger(base) && base >= 0 && path.startsWith("sync/");
      if (incremental && reading) return server.close(1000, "renew");
      if (incremental) locked = reading = true;
      pending++;
      counted = true;
      const response = await read(path);
      const body = await response.json();
      const message =
        incremental && response.ok ? await diff(body, base) : body;
      server.send(JSON.stringify([key, response.status, message]));
      if (response.status === 401 || response.status === 429)
        server.close(1000, "pause");
    } catch {
      try {
        server.close(1011, "retry");
      } catch {}
    } finally {
      if (locked) reading = false;
      if (counted) pending--;
    }
  });
  return new Response(null, { status: 101, webSocket: client });
}
