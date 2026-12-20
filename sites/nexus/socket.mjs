// Connection-private fingerprints. Fast validation is only allowed against a
// matching acknowledged version, with a session and quota check on each tick.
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
import { budget } from "./economy.mjs";
import { api } from "./api.mjs";
// Same authentication, revocation, visibility checks and rate limits as HTTPS.
// Only idempotent chat commands. Reuse the original cookie, origin and client IP.
export function command(origin, headers, path, payload, token, client) {
  if (
    !["prompt", "reply", "mode", "skip", "rate", "close"].includes(path) ||
    client !== 1 ||
    headers.get("Origin") !== origin ||
    typeof payload !== "string" ||
    new TextEncoder().encode(payload).length > 180000 ||
    typeof token !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(token)
  )
    return null;
  const h = new Headers(headers);
  h.set("Content-Type", "application/json");
  h.set("Idempotency-Key", token);
  h.set("X-NE3XS-Client", "1");
  h.delete("Content-Length");
  return new Request(origin + "/api/" + path, {
    headers: h,
    method: "POST",
    body: payload,
  });
}
export function expandRead(route, waitFor) {
  if (Number.isSafeInteger(route) && route >= 0)
    return "sync/events?cursor=" + route;
  if (typeof route !== "string" || !/^[aw]\d{1,18}$/.test(route)) return route;
  if (route[0] === "w" && !waitFor) return null;
  return (
    "sync/events?cursor=" +
    route.slice(1) +
    (route[0] === "w" ? "&wait=" + waitFor : "&work=1")
  );
}
export async function socket(req, env) {
  const url = new URL(req.url);
  if (
    typeof WebSocketPair === "undefined" ||
    req.method !== "GET" ||
    req.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
    req.headers.get("Origin") !== url.origin ||
    env.pressure >= 3
  )
    return new Response(null, { status: 403 });
  const headers = new Headers(req.headers);
  headers.delete("Upgrade");
  headers.delete("Connection");
  headers.delete("X-NE3XS-Revision");
  headers.set("X-NE3XS-Client", "1");
  // A long-lived connection must observe the same budget cutoff as HTTP.
  env = { ...env };
  let checked = Date.now();
  async function refreshPressure() {
    const date = new Date();
    const row = await env.DB.prepare(
      "select hits from request_meter where month=?",
    )
      .bind(date.toISOString().slice(0, 7))
      .all();
    env.pressure = budget(
      row.results[0]?.hits ?? 0,
      row.meta?.size_after ?? 0,
      date,
    );
    checked = date.getTime();
  }
  const read = (path, stream) =>
    api(
      new Request(url.origin + "/api/" + path, { headers }),
      stream ? { ...env, stream } : env,
    );
  let stream = {},
    sentVersion = 0;
  if (!(await read("live/check")).ok)
    return new Response(null, { status: 401 });
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  const end = Date.now() + 1200000;
  const diff = encoder();
  let reading = false;
  let pending = 0;
  server.addEventListener("message", async ({ data }) => {
    let locked = false,
      counted = false;
    try {
      if (
        typeof data !== "string" ||
        data.length > 190000 ||
        Date.now() > end ||
        pending >= 2
      )
        return server.close(1000, "renew");
      const [key, route, base, token, clientFlag] = JSON.parse(data);
      const path = expandRead(route, stream.waitFor);
      const write = token !== undefined;
      const request = write
        ? command(url.origin, headers, path, base, token, clientFlag)
        : null;
      if (write && !request) return server.close(1008, "invalid");
      if (
        !Number.isSafeInteger(key) ||
        typeof path !== "string" ||
        (!write &&
          !/^(sync\/events\?cursor=\d{1,18}(?:(?:&wait=[a-f0-9-]{36}|&work=1)(?:&typing=[a-f0-9-]{36})?)?|rtc\/list\?p=[a-f0-9-]{36})$/.test(
            path,
          ))
      )
        return server.close(1008, "invalid");
      const incremental =
        Number.isSafeInteger(base) && base >= 0 && path.startsWith("sync/");
      if (incremental && reading) return server.close(1000, "renew");
      if (incremental) locked = reading = true;
      pending++;
      counted = true;
      if (Date.now() - checked >= 60000) await refreshPressure();
      if (incremental && base !== sentVersion) stream = {};
      const response = request
        ? await api(request, env)
        : await read(path, incremental ? stream : undefined);
      if (write && response.ok && (path === "reply" || path === "skip")) {
        stream.refill = true;
        stream.stamp = null;
      }
      const body = await response.json();
      const message =
        incremental && response.ok
          ? body.unchanged
            ? body.serverTime
            : await diff(body, base)
          : body;
      if (incremental && response.ok && message.v) sentVersion = message.v;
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
