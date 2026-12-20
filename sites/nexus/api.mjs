import { sample, budget, meterStatement, meter } from "./economy.mjs";
import { windowFor, planContext, levels } from "./context.mjs";
import { media } from "./media.mjs";
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { z } from "zod";
import ip from "ipaddr.js";
const enc = new TextEncoder(),
  uuid = () => crypto.randomUUID(),
  movementId = () =>
    btoa(
      String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))),
    ).slice(0, 22),
  M = 1e6,
  day = 86400;
const octets = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);
function hex(b) {
  let out = "";
  for (const byte of new Uint8Array(b)) out += octets[byte];
  return out;
}
const hash = async (s) =>
  hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
// Only reuse a non-extractable key, never another request's in-flight I/O.
let lastRoutingKey;
async function routingKey(secret) {
  if (lastRoutingKey?.secret === secret) return lastRoutingKey.key;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  lastRoutingKey = { secret, key };
  return key;
}
export async function mac(secret, s) {
  let k = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(s)));
}
export function tokens(s) {
  let n = 0;
  for (let c of s.replace(/\s/g, ""))
    n += /[぀-ヿ一-鿿가-힯　-〿＀-￯]/u.test(c) ? 8 : 3;
  return Math.min(4000, Math.max(1, Math.ceil(n / 12)));
}
export const reward = (t, q, d) =>
  q < 4
    ? 0
    : Math.min(
        50 * M,
        Math.floor((((5 * M + 8 * M * Math.log1p(t / 120)) * q) / 5) * d),
      );
export const demand = (p, s) => Math.min(2, 0.5 + (0.5 * p) / Math.max(1, s));
const fail = (error, status = 400) => {
  throw Object.assign(new Error(error), { status });
};
const json = (data, status = 200, cookie) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Poll-Interval-Ms": "5000",
      ...(cookie ? { "Set-Cookie": cookie } : {}),
    },
  });
const cookie = (v, age = 2592000) =>
  "__Host-ne3xs=" +
  v +
  "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=" +
  age;
const str = z.string().trim().min(1),
  id = z.string().uuid(),
  int = (a, b) => z.number().int().min(a).max(b),
  lang = str.regex(/^[a-z]{2,3}$/);
const formats = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "audio/webm",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
];
const enabled = (mime) =>
  mime.startsWith("image/")
    ? media.FF_MEDIA_IMAGE_P2P
    : media.FF_MEDIA_AUDIO_CLIP_P2P;
// Only ephemeral P-256 public points are exchanged. No file or private key fields.
const publicPoint = z.string().regex(/^04[0-9a-f]{128}$/);
const schema = {
  "rtc/invite": {
    fee: int(0, 2).optional(),
    r: id,
    mime: z.enum(formats),
    bytes: int(1, 10485760),
    point: publicPoint.optional(),
  },
  "rtc/join": { id, point: publicPoint },
  "rtc/ack": { id },
  "rtc/accept": { id },
  "rtc/end": { id, reason: z.literal("no_route").optional() },
  "rtc/describe": {
    id,
    type: z.enum(["offer", "answer"]),
    sdp: str.max(16384),
  },
  options: {
    kind: z.enum(["signup", "login", "add", "erase"]),
    age: z.boolean(),
  },
  finish: {
    lang: lang.optional(),
    challenge: id,
    credential: z.record(z.string(), z.unknown()),
  },
  mode: {
    mode: z.enum(["ask", "answer", "idle"]),
    cap: int(1, 10).optional(),
    lang: z.array(lang).min(1).max(10),
    tags: z.string().max(128),
  },
  prompt: {
    fee: int(0, 10).optional(),
    body: str.max(6000),
    context: z.array(str.max(6000)).max(128),
    ultra: z.literal(true).optional(),
    parent: id.optional(),
    follow: id.optional(),
    inherit: z.literal(true).optional(),
    plan: z
      .object({
        tier: int(0, 2),
        pins: z.array(int(0, 64)).max(64),
        price: int(0, 8),
      })
      .strict()
      .optional(),
    lang,
    tag: z.string().max(40),
    kind: z.enum(["adaptive", "unicast", "multicast", "broadcast"]),
    n: int(1, 30),
    priority: int(0, 2),
    days: int(1, 7),
    bounty: int(0, 500),
  },
  reply: { p: id, body: str.max(6000), ask: int(0, 200) },
  skip: { p: id },
  close: { p: id },
  rate: { r: id, q: int(1, 5) },
  tip: { r: id, amount: int(1, 200) },
  release: { r: id, amount: int(1, 500) },
  report: { p: id, r: id.optional(), reason: str.max(500) },
  block: { p: id, r: id.optional() },
  logout: {},
  remove: { key: str.max(2048) },
};
const parsers = new Map();
export function quote(b) {
  return (
    [0, 2, 5][b.priority] +
    (b.days - 1) * 2 +
    (b.kind === "broadcast"
      ? b.n > 15
        ? 20
        : 10
      : b.kind === "multicast"
        ? Math.max(0, b.n - 3)
        : 0) +
    (b.context.length > 64 || enc.encode(b.context.join("")).length > 65536
      ? 8
      : b.context.length > 32 || enc.encode(b.context.join("")).length > 32768
        ? 3
        : 0)
  );
}
function tokenize(text) {
  return text
    .toLowerCase()
    .split(/[,、 ]+/)
    .filter(Boolean);
}
export function affinity(history, tag, lang, brief, parts = tokenize) {
  const topics = new Set(parts(tag));
  let total = 0,
    count = 0;
  for (const [topic, language, short, skip, stars, shortReply] of history) {
    if (!skip && !stars) continue;
    const match = parts(topic).some((x) => topics.has(x));
    const weight =
      (match ? 0.55 : 0) +
      (lang === language ? 0.28 : 0) +
      (short === brief ? 0.1 : 0);
    const signal = stars ? Math.min(1, (stars - 2) / 3) : -1;
    total += weight * signal + (stars && shortReply === brief ? 0.07 : 0);
    count++;
  }
  return (0.28 * total) / (count + 3);
}
// Smoothed estimate of a prompt reply. Ignore still-live opportunities.
export function forecast(history, tag, brief, parts = tokenize) {
  let wins = 2,
    n = 4,
    quality = 0,
    specialty = "",
    best = 0;
  const topics = new Map(),
    wanted = new Set(parts(tag));
  for (const [topic, , short, skip, stars, , delay, age] of history) {
    if (!stars && !skip && age < 60) continue;
    const keys = parts(topic),
      same = keys.some((k) => wanted.has(k));
    const weight = (same ? 3 : 1) * (brief === short ? 1 : 0.65);
    n += weight;
    if (stars) {
      wins += weight * (delay <= 30 ? 1 : delay <= 60 ? 0.7 : 0.3);
      if (stars >= 4) {
        for (const key of new Set(keys)) {
          const value = (topics.get(key) || 0) + 1;
          topics.set(key, value);
          if (value > best) {
            best = value;
            specialty = key;
          }
        }
        if (same) quality++;
      }
    }
  }
  return {
    prob: wins / n,
    skill: quality / (3 + quality),
    specialty: best >= 2 ? specialty : "",
  };
}
export function width(count, prob, congested) {
  return congested || count < 5 ? 1 : count >= 12 && prob < 0.62 ? 3 : 2;
}
export function bonus(age) {
  return age >= 60 ? 2 : age >= 30 ? 1.5 : age >= 15 ? 1.2 : 1;
}
function overlap(tag, tags) {
  if (tag === tags) return /[^,、 ]/.test(tag) ? 1 : 0.5;
  let a = new Set(
      tag
        .toLowerCase()
        .split(/[,、 ]+/)
        .filter(Boolean),
    ),
    b = new Set(
      tags
        .toLowerCase()
        .split(/[,、 ]+/)
        .filter(Boolean),
    );
  return a.size
    ? [...a].filter((t) => b.has(t)).length / new Set([...a, ...b]).size
    : 0.5;
}
export function score(c, tag) {
  return (
    0.35 * overlap(tag, c.tags) +
    (0.25 * (c.total + 17.5)) / (c.count + 5) / 5 +
    (0.2 * (c.answered + 1)) / (c.received + 2) +
    0.1 * (1 - c.busy / c.cap) +
    0.1 * Math.random()
  );
}
export async function api(req, env) {
  const usage = env.meterInBatch ? { date: new Date(), counted: false } : null;
  try {
    return await handle(req, env, usage);
  } catch (e) {
    let msg = String(e.cause || e);
    if (e.status) return json({ error: e.message }, e.status);
    if (e instanceof z.ZodError) return json({ error: "INVALID_INPUT" }, 400);
    if (msg.includes("QUEUE_SATURATED"))
      return json({ error: "QUEUE_SATURATED" }, 429);
    if (msg.includes("INSUFFICIENT_EMP"))
      return json({ error: "INSUFFICIENT_EMP" }, 409);
    if (/constraint|ALREADY_RATED/i.test(msg))
      return json({ error: "CONFLICT" }, 409);
    const category = msg.match(
      /no such column|no such table|syntax error|foreign key mismatch|not authorized|SQLITE_[A-Z_]+|wrong number|too many|type mismatch|unsupported type|ambiguous column|readonly|not supported|invalid parameter/i,
    )?.[0];
    console.error(
      "NE3XS",
      e.name,
      category || (msg.includes("D1") ? "database" : "request"),
    );
    return json({ error: "UNAVAILABLE" }, 503);
  } finally {
    // Requests rejected before the preflight (bad origin, invalid body,
    // missing cookie) also consume a request. No retries after a committed batch.
    if (usage && !usage.counted)
      await meter(env.DB).catch(() =>
        console.warn("Request meter unavailable"),
      );
  }
}
async function handle(req, env, usage) {
  const url = new URL(req.url),
    path = url.pathname.slice(5),
    now = Math.floor(Date.now() / 1000),
    db = env.DB;
  const sql = (s, ...args) =>
      args.length ? db.prepare(s).bind(...args) : db.prepare(s),
    one = (...a) => sql(...a).first(),
    all = async (...a) => (await sql(...a).all()).results;
  if (path === "health")
    return json({
      ok: !!(await one("select count(*) n from config")),
      media: media.FF_MEDIA_IMAGE_P2P || media.FF_MEDIA_AUDIO_CLIP_P2P,
    });
  if (
    req.headers.get("X-NE3XS-Client") !== "1" ||
    (req.method === "POST" && req.headers.get("Origin") !== url.origin)
  )
    fail("FORBIDDEN", 403);
  if (path === "config/flags" && req.method === "GET") return json(media);
  if (
    path.startsWith("rtc/") &&
    ![
      "rtc/invite",
      "rtc/accept",
      "rtc/join",
      "rtc/ack",
      "rtc/describe",
      "rtc/end",
      "rtc/list",
    ].includes(path)
  )
    fail("FEATURE_DISABLED", 403);
  const post = req.method === "POST";
  if (!post && req.method !== "GET") fail("METHOD", 405);
  let b;
  if (post) {
    if (!Object.hasOwn(schema, path)) fail("NOT_FOUND", 404);
    if (!req.headers.get("Content-Type")?.startsWith("application/json"))
      fail("JSON_REQUIRED");
    let raw = "",
      reader = req.body?.getReader(),
      dec = new TextDecoder(),
      bytes = 0;
    if (!reader) fail("EMPTY");
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((bytes += value.length) > 180000) fail("TOO_LARGE", 413);
      raw += dec.decode(value, { stream: true });
    }
    try {
      if (!parsers.has(path)) parsers.set(path, z.strictObject(schema[path]));
      b = parsers.get(path).parse(JSON.parse(raw + dec.decode()));
    } catch {
      fail("INVALID_INPUT");
    }
  }
  const sessionHash = hash(
    req.headers
      .get("cookie")
      ?.match(/(?:^|; *)__Host-ne3xs=([a-f0-9-]+)/)?.[1] || "",
  );
  // Both digests use the validated, immutable request. No database work
  // or identity checks are skipped, and no digest is shared across requests.
  const [sid, writeHash] = await Promise.all([
    sessionHash,
    post && (path === "prompt" || path === "reply")
      ? hash(path + JSON.stringify(b))
      : null,
  ]);
  const auth = post && ["options", "finish"].includes(path);
  let pressure = env.pressure ?? 0;
  const preflight = async (checks) => {
    if (!usage) return db.batch(checks);
    const [entry, ...rows] = await db.batch([
      meterStatement(db, usage.date),
      ...checks,
    ]);
    usage.counted = true;
    pressure = budget(
      entry.results[0].hits,
      entry.meta?.size_after ?? 0,
      usage.date,
    );
    return rows;
  };
  const syncRequest = !post && path === "sync/events";
  const composing = syncRequest && url.searchParams.get("typing");
  const watching = syncRequest && url.searchParams.get("wait");
  const signalLive = composing && id.safeParse(composing).success;
  const watchLive = watching && id.safeParse(watching).success;
  const sessionJoin = " from sessions s join users a on a.id=s.u";
  const validSession = " where s.id=? and s.expires>? and a.active=1";
  const account = sessionJoin + validSession;
  const minute = Math.floor(now / 60);
  const command =
    post && !auth && !path.startsWith("rtc/") && path !== "logout";
  const requestId = req.headers.get("Idempotency-Key");
  let me, secret, net, previous, preflightSize, replyParent;
  if (path === "live/check" && !post) {
    if (!(await one("select 1" + account, sid, now))) fail("LOGIN", 401);
    return json({ ok: true });
  }
  if (auth) {
    const initial = await preflight([
      sql("select v from secrets where k='alias'"),
      sql("select a.id" + account, sid, now),
    ]);
    secret = initial[0].results[0]?.v;
    me = initial[1].results[0];
  } else {
    if (!req.headers.get("cookie")?.includes("__Host-ne3xs="))
      fail("LOGIN", 401);
    // One trip to D1. A stale connection pays the same auth and quota checks
    // as HTTP. None of the internal columns are serialized into a snapshot.
    const signal = path.startsWith("rtc/") && post;
    const marketFields =
      syncRequest || path === "prompt"
        ? `,
      (select sampled from market where id=1) sampled,
      (select fee from market where id=1) fee,
      coalesce((select v from config where k='premium'),0) premium`
        : "";
    const watched =
      syncRequest && env.stream
        ? `,
      coalesce((select v from config where k='erasure_epoch'),0) erased,
      exists(select 1 from peer_links where dst=a.id and expires>unixepoch()
        and phase in ('invite','https_invite')) incoming`
        : "";
    const parent =
      path === "reply"
        ? `,(select p.u from assignments i join prompts p on p.id=i.p where i.p=? and i.u=a.id and i.skip=0
        and not exists(select 1 from blocks where (u=p.u and v=i.u) or (v=p.u and u=i.u))) replyOwner,exists(select 1 from waiting_first where until_ts>unixepoch()) hasWaiting`
        : "";
    const check = await preflight([
      sql(
        "select a.*,(select v from secrets where k='alias') secret" +
          marketFields +
          watched +
          (watchLive
            ? `,exists(select 1 from composing t join prompts h on h.id=t.p join assignments i on i.p=t.p and i.u=t.u where t.p=? and h.u=a.id and i.skip=0 and t.until_ts>unixepoch() and not exists(select 1 from blocks where (u=t.u and v=a.id) or (v=t.u and u=a.id))) writing`
            : "") +
          parent +
          (command
            ? ",ik.h cachedHash,ik.result cachedResult" +
              sessionJoin +
              " left join idempotency_keys ik on ik.u=a.id and ik.k=?" +
              validSession
            : account),
        ...(watchLive ? [watching] : []),
        ...(parent ? [b.p] : []),
        ...(command ? [requestId] : []),
        sid,
        now,
      ),
      sql(
        "insert into limits select a.id||?,1,?" +
          account +
          " on conflict(k) do update set n=n+1 where n<? returning n",
        ":" + (signal ? "signal" : post ? "w" : "r") + minute,
        now + 120,
        sid,
        now,
        signal ? 30 : post ? 60 : 90,
      ),
      ...(signalLive
        ? [
            sql(
              `insert into composing
 select h.id,a.id,unixepoch(),unixepoch()+6 from prompts h join assignments i on i.p=h.id join users a on a.id=i.u join sessions s on s.u=a.id
 where h.id=? and s.id=? and s.expires>? and a.active=1 and i.skip=0 and h.closed=0 and h.expires>unixepoch()
 and changes()=1 and not exists(select 1 from responses where p=h.id)
 and not exists(select 1 from blocks where (u=a.id and v=h.u) or (u=h.u and v=a.id))
 on conflict(p) do update set u=excluded.u,until_ts=excluded.until_ts where composing.until_ts<=unixepoch()+3 and (composing.u=excluded.u or composing.until_ts<=unixepoch())`,
              composing,
              sid,
              now,
            ),
          ]
        : []),
    ]);
    me = check[0].results[0];
    if (!me) fail("LOGIN", 401);
    if (!check[1].results.length) fail("QUEUE_SATURATED", 429);
    secret = me.secret;
    preflightSize = check[1].meta?.size_after;
    // The indexed lookup is scoped to the authenticated account. The
    // unique write and conflict replay below still serialize concurrent retries.
    if (command && me.cachedHash != null)
      previous = { h: me.cachedHash, result: me.cachedResult };
    if (me.replyOwner) replyParent = { id: b.p, u: me.replyOwner };
  }
  const u = me?.id;
  if (
    pressure >= 3 &&
    (path === "rtc/invite" || (path === "options" && b.kind === "signup"))
  )
    fail("BUDGET_PAUSE", 429);
  if (!secret) {
    await sql(
      "insert or ignore into secrets values('alias',?)",
      uuid() + uuid(),
    ).run();
    secret = (await one("select v from secrets where k='alias'")).v;
  }
  let authLimit;
  if (auth) {
    const addr = ip.process(req.headers.get("CF-Connecting-IP") || "0.0.0.0");
    net = await mac(
      secret,
      "net:" +
        addr
          .toByteArray()
          .slice(0, addr.kind() === "ipv4" ? 3 : 6)
          .join("."),
    );
    authLimit = sql(
      "INSERT INTO limits VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=n+1 WHERE n<40 RETURNING n",
      net + ":w" + minute,
      now + 120,
    );
    if (path === "options" && b.kind !== "signup" && !(await authLimit.first()))
      fail("QUEUE_SATURATED", 429);
  }
  const prices = () =>
    me?.sampled > now - 60 ? me : sample(db, now, pressure);
  const guard = (s, ...a) =>
      sql(
        "INSERT INTO guards VALUES(1,CASE WHEN " + s + " THEN 1 ELSE 0 END)",
        ...a,
      ),
    clear = sql("DELETE FROM guards");
  const move = (src, dst, amount, kind, p = null, r = null) =>
    sql(
      "insert into movements values(?,?,?,?,?,?,?,?,?)",
      movementId(),
      src,
      dst,
      amount,
      kind,
      p,
      r,
      now,
      u || null,
    );
  if (auth) {
    let rpID = url.hostname;
    if (path === "options") {
      if (b.kind === "signup" && !b.age) {
        if (!(await authLimit.first())) fail("QUEUE_SATURATED", 429);
        fail("AGE_GATE_REQUIRED", 403);
      }
      if (["add", "erase"].includes(b.kind) && !u) fail("LOGIN", 401);
      let user = b.kind === "signup" ? uuid() : u || "",
        cid = uuid();
      let options = ["login", "erase"].includes(b.kind)
        ? await generateAuthenticationOptions({
            rpID,
            userVerification: "required",
          })
        : await generateRegistrationOptions({
            rpID,
            rpName: "NE3XS",
            userName: "NE3XS " + user.slice(0, 6),
            userID: enc.encode(user),
            authenticatorSelection: {
              residentKey: "required",
              userVerification: "required",
            },
            excludeCredentials:
              b.kind === "signup"
                ? []
                : await all("select id from keys where u=?", user),
          });
      // A signup creates a challenge only if the preceding rate-limit write
      // admitted the request in this same atomic batch.
      const signup = b.kind === "signup";
      const create = sql(
        "insert into challenges select ?,?,?,?,1,?" +
          (signup ? " where changes()=1" : ""),
        cid,
        user,
        b.kind,
        options.challenge,
        now + 240,
      );
      if (signup) {
        const [limit] = await db.batch([authLimit, create]);
        if (!limit.results.length) fail("QUEUE_SATURATED", 429);
      } else await create.run();
      return json({ options, challenge: cid });
    }
    const [limit, challenge] = await db.batch([
      authLimit,
      sql(
        "DELETE FROM challenges WHERE changes()=1 AND id=? AND age_confirmed=1 AND expires>? RETURNING *",
        b.challenge,
        now,
      ),
    ]);
    if (!limit.results.length) fail("QUEUE_SATURATED", 429);
    const c = challenge.results[0];
    if (!c) fail("EXPIRED", 403);
    let opts = {
      response: b.credential,
      expectedChallenge: c.value,
      expectedOrigin: url.origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    };
    let tx = [],
      user = c.u;
    if (["login", "erase"].includes(c.kind)) {
      let k = await one(
        "SELECT keys.* FROM keys JOIN users ON keys.u=users.id WHERE keys.id=? AND active=1",
        str.parse(b.credential.id),
      );
      if (!k) fail("AUTH", 403);
      let v = await verifyAuthenticationResponse({
        ...opts,
        credential: {
          id: k.id,
          publicKey: new Uint8Array(JSON.parse(k.pub)),
          counter: k.counter,
        },
      }).catch(() => null);
      if (!v?.verified) fail("AUTH", 403);
      if (c.kind !== "login" && (!u || c.u !== u || k.u !== u))
        fail("AUTH", 403);
      user = k.u;
      tx.push(
        sql(
          "update keys set counter=? where id=? and counter=?",
          v.authenticationInfo.newCounter,
          k.id,
          k.counter,
        ),
        guard("changes()=1"),
        clear,
      );
    } else {
      if (c.kind === "add" && u !== user) fail("AUTH", 403);
      let v = await verifyRegistrationResponse(opts).catch(() => null);
      if (!v?.verified) fail("AUTH", 403);
      let k = v.registrationInfo.credential;
      if (c.kind === "signup")
        tx.push(
          sql(
            "insert into users(id,created,age,net,lang) values(?,?,1,?,?)",
            user,
            now,
            net,
            b.lang || "ja",
          ),
          sql(
            "insert into movements select ?,'mint',?,20000000,'grant',null,null,?,null where (select count(*) from users where net=? and created>?)<=2",
            movementId(),
            user,
            now,
            net,
            now - day,
          ),
        );
      tx.push(
        sql(
          "insert into keys values(?,?,?,?)",
          k.id,
          user,
          JSON.stringify([...k.publicKey]),
          k.counter,
        ),
      );
    }
    if (c.kind === "erase") {
      // Irreversible sign-out and erasure. No change to historical ledger rows.
      tx.push(
        sql(
          "update users set active=0,mode='idle',tags='',lang='',net=null,seen=0 where id=? and active=1",
          u,
        ),
        guard("changes()=1"),
        clear,
        sql(
          "update prompts set closed=1,body='',context='[]',tag='',expires=min(expires,?) where u=?",
          now,
          u,
        ),
        sql("update responses set body='' where u=?", u),
        sql("update dag_seed set q='',a='' where author=?", u),
        sql("delete from peer_links where src=? or dst=?", u, u),
        sql("delete from blocks where u=? or v=?", u, u),
        sql("delete from asker_icons where owner=?", u),
        sql("delete from daily_scratch where u=?", u),
        sql("delete from retired_stats where u=?", u),
        sql(
          "delete from context_plans where child in(select id from prompts where u=?)",
          u,
        ),
        sql(
          "delete from dag_paths where child in(select id from prompts where u=?)",
          u,
        ),
        sql(
          "delete from follow_context where child in(select id from prompts where u=?)",
          u,
        ),
        sql(
          `insert into movements select lower(hex(randomblob(16))),'esc:'||id,u,
          (select sum(delta_micro_emp) from ledger_entries where account='esc:'||prompts.id),'refund',id,null,?,null from prompts
          where u=? and (select sum(delta_micro_emp) from ledger_entries where account='esc:'||prompts.id)>0`,
          now,
          u,
        ),
        ...[
          "keys",
          "sessions",
          "challenges",
          "user_events",
          "idempotency_keys",
        ].map((table) => sql("delete from " + table + " where u=?", u)),
        sql(
          "insert into audit_logs(actor,action,at) values(?,'delete_account',?)",
          u,
          now,
        ),
      );
      await db.batch(tx);
      return json({ deleted: true }, 200, cookie("", 0));
    }
    let token = uuid() + uuid();
    tx.push(
      sql("delete from sessions where id=?", sid),
      sql(
        "insert into sessions values(?,?,?)",
        await hash(token),
        user,
        now + 30 * day,
      ),
    );
    // A new account has no earlier threads. Return its actual grant and key
    // from the registration transaction, without an extra round trip to sync.
    if (c.kind === "signup" && req.headers.get("X-NE3XS-UI") === "simple") {
      const current = pressure ? await sample(db, now, pressure) : null;
      tx.push(
        sql("update users set seen=? where id=?", now, user),
        sql(
          "select kind,at,amount delta from movements where dst=? and kind='grant'",
          user,
        ),
        sql(
          "select id,coalesce((select v from config where k='premium'),0) premium from keys where u=?",
          user,
        ),
      );
      const registered = await db.batch(tx);
      const history = registered.at(-2).results;
      return json(
        {
          ok: true,
          starter: {
            premium: registered.at(-1).results[0].premium,
            fee: current?.fee ?? 0,
            incoming: false,
            pressure,
            serverTime: Date.now(),
            local: await mac(secret, "local:" + user),
            prompts: [],
            replies: [],
            events: [],
            balance: history[0]?.delta ?? 0,
            reserved: 0,
            transferUnlocked: false,
            history,
            keys: registered.at(-1).results.map((k) => k.id),
            mode: "ask",
            lang: b.lang || "ja",
            tags: "",
            cap: 3,
          },
        },
        200,
        cookie(token),
      );
    }
    await db.batch(tx);
    return json({ ok: true }, 200, cookie(token));
  }
  if (path.startsWith("rtc/")) {
    // Both parties must belong to this exact response, not just the same prompt.
    const pair = ` from responses r join prompts p on p.id=r.p
      join assignments a on a.p=p.id and a.u=r.u
      where a.skip=0 and p.closed=0 and p.expires>unixepoch()
      and not exists(select 1 from blocks where (u=p.u and v=r.u) or (u=r.u and v=p.u))
      and not exists(select 1 from users where id in (r.u,p.u) and active=0)`;
    const live = `expires>unixepoch() and (src=? or dst=?) and exists(select 1 ${pair} and r.id=peer_links.r and src in(p.u,r.u) and dst in(p.u,r.u))`;
    if (!post) {
      const p = url.searchParams.get("p");
      if (
        path !== "rtc/list" ||
        !id.safeParse(p).success ||
        !(await one("select 1 " + pair + " and p.id=? and ? in(p.u,r.u)", p, u))
      )
        fail("NOT_FOUND", 404);
      const links = await all(
        `select id,r,src=? mine,mime,bytes,phase,case when (phase='https_invite' and dst=?) or (phase='https_stream' and src=?) then sdp end point,case when (phase='offer' and dst=?) or (phase='answer' and src=?) then sdp end sdp from peer_links where ${live} and r in(select id from responses where p=?) order by expires desc limit 10`,
        u,
        u,
        u,
        u,
        u,
        u,
        u,
        p,
      );
      return json({ links: links.filter((x) => enabled(x.mime)) });
    }
    if (path === "rtc/invite") {
      if (pressure >= 2 && b.bytes > 2 * 1048576) fail("MEDIA_BUSY", 429);
      if (!enabled(b.mime)) fail("FEATURE_DISABLED", 403);
      const charge = b.point
        ? Math.min(2, Math.floor((await sample(db, now, pressure)).fee / 3))
        : 0;
      if ((b.fee ?? 0) !== charge) fail("PRICE_CHANGED", 409);
      if (charge && env.FF_EMP_MUTATIONS_PAUSED === "true")
        fail("EMP_MUTATIONS_PAUSED", 503);
      if (
        charge &&
        !(await one(
          "select 1 from wallets where user_id=? and available_micro_emp>=?",
          u,
          charge * M,
        ))
      )
        fail("INSUFFICIENT_EMP", 409);
      const key = uuid();
      await sql(
        "delete from peer_links where expires<=? or (phase='no_route' and (src=? or dst=?))",
        now,
        u,
        u,
      ).run();
      const created = await one(
        `insert or ignore into peer_links(id,r,src,dst,mime,bytes,phase,sdp,expires,delivery_fee)
         select ?,r.id,?,iif(p.u=?,r.u,p.u),?,?,?,?,?,? ${pair}
         and r.id=? and ? in (p.u,r.u)
         and not exists(select 1 from peer_links where src=? or dst=?) returning id`,
        key,
        u,
        u,
        b.mime,
        b.bytes,
        b.point ? "https_invite" : "invite",
        b.point ?? null,
        now + 60,
        charge,
        b.r,
        u,
        u,
        u,
      );
      if (!created) fail("UNAVAILABLE", 404);
      return json({ id: key });
    }
    if (path === "rtc/join" || path === "rtc/ack") {
      const join = path === "rtc/join";
      if (
        !join &&
        env.FF_EMP_MUTATIONS_PAUSED === "true" &&
        (await one(
          "select 1 from peer_links where id=? and dst=? and delivery_fee>0",
          b.id,
          u,
        ))
      )
        fail("EMP_MUTATIONS_PAUSED", 503);
      const row = await one(
        `update peer_links set phase=?,sdp=?,expires=unixepoch()+? where id=? and phase=? and dst=? and ${live}
        and (case when mime like 'image/%' then ? else ? end)=1 returning id`,
        join ? "https_stream" : "verified",
        join ? b.point : null,
        join ? 100 : 20,
        b.id,
        join ? "https_invite" : "https_stream",
        u,
        u,
        u,
        +media.FF_MEDIA_IMAGE_P2P,
        +media.FF_MEDIA_AUDIO_CLIP_P2P,
      );
      if (!row) fail("NOT_FOUND", 404);
      return json({ ok: true });
    }
    if (path === "rtc/end" && b.reason === "no_route") {
      if (
        !(await one(
          `update peer_links set phase='no_route',sdp=null,expires=unixepoch()+20 where id=? and ((phase='accepted' and src=?) or (phase='offer' and dst=?)) and ${live} returning id`,
          b.id,
          u,
          u,
          u,
          u,
        ))
      )
        fail("NOT_FOUND", 404);
      return json({ ok: true });
    }
    if (path === "rtc/end") {
      if (
        !(await one(
          "delete from peer_links where id=? and (src=? or dst=?) returning id",
          b.id,
          u,
          u,
        ))
      )
        fail("NOT_FOUND", 404);
      return json({ ok: true });
    }
    const accept = path === "rtc/accept",
      offer = b.type === "offer";
    if (
      !accept &&
      (enc.encode(b.sdp).length + 128 > 16384 ||
        !b.sdp.startsWith("v=0") ||
        !/^m=application .*webrtc-datachannel/m.test(b.sdp) ||
        (b.sdp.match(/^m=/gm) || []).length !== 1 ||
        !/^a=candidate:/m.test(b.sdp) ||
        !/^a=fingerprint:sha-256 /im.test(b.sdp) ||
        b.sdp
          .split(/\r?\n/)
          .some(
            (l) =>
              !/^(v=0|o=|s=-|t=|c=|m=application |a=(group:|extmap-allow-mixed|msid-semantic:|ice-|fingerprint:|setup:|mid:|sctp|candidate:|end-of-candidates|max-message-size:|sendrecv|tls-id:))/.test(
                l,
              ),
          ))
    )
      fail("INVALID_SDP");
    const prior = accept ? "invite" : offer ? "accepted" : "offer";
    const row = await one(
      `update peer_links set phase=?,sdp=?,expires=unixepoch()+60 where id=? and phase=? and ${offer ? "src" : "dst"}=? and ${live}
      and (case when mime like 'image/%' then ? else ? end)=1 returning id`,
      accept ? "accepted" : b.type,
      accept ? null : b.sdp + "\r\n",
      b.id,
      prior,
      u,
      u,
      u,
      +media.FF_MEDIA_IMAGE_P2P,
      +media.FF_MEDIA_AUDIO_CLIP_P2P,
    );
    if (!row) fail("NOT_FOUND", 404);
    return json({ ok: true });
  }
  const blocked =
    "not exists(select 1 from blocks where (u=prompts.u and v=?) or (v=prompts.u and u=?))";
  const access =
    "(prompts.u=? or (exists(select 1 from assignments where p=prompts.id and u=? and skip=0) and " +
    blocked +
    "))";
  const escrow = `(coalesce((select sum(amount) from movements where dst='esc:'||prompts.id),0)
              -coalesce((select sum(amount) from movements where src='esc:'||prompts.id),0))`;
  const refund = (where, ...args) =>
    sql(
      "insert into movements select lower(hex(randomblob(16))),'esc:'||id,u," +
        escrow +
        ",'refund',id,null,?,null from prompts where (" +
        where +
        ") and " +
        escrow +
        ">0",
      now,
      ...args,
    );
  const open = "closed=0 and expires>unixepoch()";
  // Every retained quote must respect both directions of blocking, including legacy single pairs.
  const safeQuote = (
    child,
    recipient,
  ) => `not exists(select 1 from follow_routes f
    left join follow_context fc on fc.child=f.child
    join json_each(coalesce(fc.authors,json_array(f.preferred))) author
    join blocks bl on ((bl.u=author.value and bl.v=${recipient}) or (bl.v=author.value and bl.u=${recipient}))
    where f.child=${child})`;
  // First delivery remains ahead of fan-out. Protect old work, then rescue
  // near the end of a short visit, then give new arrivals a chance.
  const queueTier = (prefix = "") =>
    `case when ${prefix}kind!='adaptive' then 0 when ${prefix}created<=unixepoch()-1800 then -3 when ${prefix}priority>0 or (${prefix}created<=unixepoch()-420 and ${prefix}created>unixepoch()-540) then -2 when ${prefix}created>unixepoch()-120 then -1 else 0 end`;
  const queueOrder = `${queueTier()},created-case priority when 2 then 300 when 1 then 120 else 0 end,id`;
  // A four-digit HMAC prefix can collide. Keep the displayed format and
  // avoid reusing even a skipped person's alias. The UNIQUE pair remains
  // authoritative if two workers race to deliver the same prompt.
  const takenAliases =
    "(select json_group_array(alias) from assignments where p=prompts.id) aliases";
  function aliasFor(p) {
    const taken = new Set(p.aliases ? JSON.parse(p.aliases) : []);
    return async (person, digest) => {
      const subject = p.id + ":" + person;
      let signature = digest ?? (await mac(secret, subject));
      for (let trial = 0; trial < 16; trial++) {
        const alias = "Human #" + signature.slice(0, 4).toUpperCase();
        if (!taken.has(alias)) {
          taken.add(alias);
          return alias;
        }
        signature = await mac(secret, subject + ":" + (trial + 1));
      }
      fail("QUEUE_SATURATED", 429);
    };
  }
  // Drive each capacity check from the responder's inbox, never from every
  // open question. The CROSS JOIN fixes the order for SQLite with cold stats.
  const busy =
    "(select count(*) from assignments a cross join prompts z on a.p=z.id where a.u=users.id and a.skip=0 and z.closed=0 and z.expires>unixepoch() and not exists(select 1 from responses r where r.p=a.p and (z.kind='adaptive' or r.u=a.u)))";
  const baseEligible = (seen, owner, lang) =>
    `active=1 and mode='answer' and seen>=${seen} and users.id!=${owner} and instr(','||lang||',',','||${lang}||',')>0 and not exists(select 1 from blocks where u=users.id and v=${owner}) and not exists(select 1 from blocks where v=users.id and u=${owner})`;
  const eligible = baseEligible("?", "?", "?") + " and " + busy + "<cap";
  const shortlist = (p, fresh = false) =>
    sql(
      // OFFSET 0 keeps the pool as a SQLite coroutine: evaluate each inbox
      // count once and stream it into the random shortlist. No pool size cap.
      // Sample eligible users before loading per-person histories. Keep the
      // preferred respondent in the shortlist, then score exactly as before.
      `with pool as (select id,tags,cap,seen,${busy} busy from users where ` +
        baseEligible("?", "?", "?") +
        (fresh
          ? " "
          : " and not exists(select 1 from assignments where u=users.id and p=?) ") +
        (p.preferred ? "and " + safeQuote("?", "users.id") : "") +
        " limit -1 offset 0),shortlist as (select * from pool where busy<cap order by " +
        (p.preferred ? "(id=?) desc," : "") +
        "random() limit 64" +
        ") " +
        `select id,tags,cap,seen,live.signals, users.busy,
           coalesce(old.rated,0)+coalesce(live.rated,0) count,
           coalesce(old.total,0)+coalesce(live.total,0) total,
           coalesce(old.received,0)+coalesce(live.received,0) received,
           coalesce(old.answered,0)+coalesce(live.answered,0) answered
           from shortlist as users left join retired_stats old on old.u=users.id
           left join routing_stats live on live.u=users.id`,
      now - 45,
      p.u,
      p.lang,
      p.u,
      p.u,
      ...(fresh ? [] : [p.id]),
      ...(p.preferred ? [p.id, p.preferred] : []),
    );
  async function dispatch(target = null, firstPass = false, direct = null) {
    // Filter before LIMIT. Skips release capacity but remain in the exclusion set.
    const pool = direct
      ? [direct]
      : await all(
          `
      with available_users as materialized (
        select id,lang from users where mode='answer' and active=1 and seen>=? and ${busy}<cap
      )
      select id,u,kind,tag,lang,length(body)<=140 brief,(select preferred from follow_routes where child=prompts.id) preferred, case when kind!='adaptive' then n
        when created > ?-15 then 3 when created > ?-45 then 6
        when created<=unixepoch()-60 and ${pressure === 0 && !target ? "1" : "0"}=1 and not exists(select 1 from waiting_first where until_ts>unixepoch())
        and not exists(select 1 from follow_routes where child=prompts.id) and context='[]'
        and exists(select 1 from available_users spare where spare.id<>prompts.u
          and instr(','||spare.lang||',',','||prompts.lang||',')>0
          and not exists(select 1 from assignments where p=prompts.id and u=spare.id)
          and not exists(select 1 from blocks where (u=spare.id and v=prompts.u) or (v=spare.id and u=prompts.u))
          limit 1 offset 43) then 12 else 10 end as wave,
        (select count(*) from assignments where p=prompts.id and skip=0) as occupied, ${takenAliases}
      from prompts where ${open} and kind!='follow' ${target ? "and id=?" : ""}
        and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id))
        and occupied < wave
        and (occupied=0 or not exists(select 1 from composing t join assignments i on i.p=t.p and i.u=t.u and i.skip=0
          where t.p=prompts.id and t.until_ts>unixepoch() and t.started>unixepoch()-7 and not exists(select 1 from blocks where (u=t.u and v=prompts.u) or (v=t.u and u=prompts.u))))
        ${
          target
            ? ""
            : `and exists(select 1 from available_users) and exists(select 1 from available_users c where c.id<>prompts.u and instr(','||c.lang||',',','||prompts.lang||',')>0
          and ${safeQuote("prompts.id", "c.id")} and not exists(select 1 from assignments where p=prompts.id and u=c.id)
          and not exists(select 1 from blocks where (u=c.id and v=prompts.u) or (v=c.id and u=prompts.u)))`
        }
      order by (occupied=0) desc, ${queueOrder} limit 12`,
          now - 45,
          now,
          now,
          ...(target ? [target] : []),
        );
    for (const p of pool) {
      // Spread first deliveries across the backlog before adding more recipients.
      const queued = pool.some(
        (item) =>
          item.lang === p.lang && item.occupied === 0 && item.id !== p.id,
      );
      let wave =
        p.kind === "adaptive" && !p.preferred && (firstPass || queued)
          ? 1
          : p.wave;
      if (p.occupied >= wave) continue;
      let slots = wave - p.occupied;
      const candidates =
        p.initialCandidates ?? (await shortlist(p).all()).results;
      // Include the preferred respondent before sampling. Recheck capacity at insertion.
      // Two last chances only for a plain root with plenty of unused capacity.
      if (wave === 12 && p.kind === "adaptive" && candidates.length < 44) {
        wave = 10;
        if (p.occupied >= wave) continue;
        slots = wave - p.occupied;
      }
      let rookie = candidates.find((c) => c.count < 10);
      if (candidates.length >= 20)
        slots = Math.min(slots, Math.ceil(candidates.length / 4));
      const specialists = new Map();
      // Scope normalized tags to one shortlist, never across requests.
      const terms = new Map();
      const parts = (t) => {
        if (!terms.has(t)) terms.set(t, tokenize(t));
        return terms.get(t);
      };
      for (const c of candidates) {
        const h = c.signals ? JSON.parse(c.signals) : [];
        for (const item of h) item[7] = now - item[7];
        const f = h.length ? forecast(h, p.tag, p.brief, parts) : null;
        c.prob =
          (f?.prob ?? 0.5) *
          (1 - (0.6 * c.busy) / c.cap) *
          (now - c.seen > 15 ? 0.65 : 1);
        c.specialty = f?.specialty;
        if (c.specialty)
          specialists.set(c.specialty, (specialists.get(c.specialty) || 0) + 1);
        c.rank =
          score(c, p.tag) +
          0.62 * (c.prob - 0.5) +
          0.24 * (f?.skill || 0) +
          (h.length ? affinity(h, p.tag, p.lang, p.brief, parts) : 0);
      }
      // Soft reserve: never exclude a scarce expert if nobody else can help.
      for (const c of candidates)
        if (
          c.specialty &&
          !p.tag
            .toLowerCase()
            .split(/[,、 ]+/)
            .includes(c.specialty) &&
          specialists.get(c.specialty) <= 2 &&
          c.busy >= c.cap - 1
        )
          c.rank -= 0.38;
      if (
        rookie &&
        candidates.length > 1 &&
        (slots >= 3 || Math.random() < 0.15)
      )
        rookie.rank += 2;
      let tx = [];
      const aliasForUser = aliasFor(p);
      const rankedCandidates = candidates.sort(
        (a, b) =>
          Number(b.id === p.preferred) - Number(a.id === p.preferred) ||
          b.rank - a.rank,
      );
      const sorted = rankedCandidates.slice(
        0,
        firstPass && p.kind === "adaptive" ? 4 : slots,
      );
      if (firstPass && !p.preferred && wave === 1 && sorted.length) {
        // Contention fallback: one ordered, guarded INSERT, with no capacity
        // reservation between candidate scoring and commit.
        const signingKey = await routingKey(secret);
        // Most writes succeed in the first four. If those slots have just
        // filled, exhaust the remaining shortlist without waiting for a pulse.
        for (const [from, to] of [
          [0, 4],
          [4, 16],
          [16, 64],
        ]) {
          if (from >= rankedCandidates.length) break;
          const ranked = await Promise.all(
            rankedCandidates
              .slice(from, to)
              .map(async (c) => [
                c.id,
                await aliasForUser(
                  c.id,
                  hex(
                    await crypto.subtle.sign(
                      "HMAC",
                      signingKey,
                      enc.encode(p.id + ":" + c.id),
                    ),
                  ),
                ),
              ]),
          );
          const assigned = await sql(
            `insert or ignore into assignments
          select ?,users.id,json_extract(c.value,'$[1]'),?,0
          from json_each(?) c cross join users where users.id=json_extract(c.value,'$[0]')
          and ${eligible}
          and not exists(select 1 from assignments where p=? and (skip=0 or u=users.id))
          and exists(select 1 from prompts where id=? and ${open}
            and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id)))
          order by c.key limit (case when exists(select 1 from waiting_first where pending<>? and until_ts>unixepoch()) then 1 else ? end) returning p`,
            p.id,
            now,
            JSON.stringify(ranked),
            now - 45,
            p.u,
            p.lang,
            p.u,
            p.u,
            p.id,
            p.id,
            p.id,
            width(
              candidates.length,
              rankedCandidates[0].prob,
              pressure || from > 0 || !direct,
            ),
          ).first();
          if (assigned) break;
        }
        continue;
      }
      for (const c of sorted) {
        const alias = await aliasForUser(c.id);
        tx.push(
          sql(
            "insert or ignore into assignments select ?,id,?,?,0 from users where id=? and " +
              eligible +
              (p.preferred ? " and " + safeQuote("?", "users.id") : "") +
              " and (select count(*) from assignments where p=? and skip=0)<? and exists(select 1 from prompts where id=? and " +
              open +
              " and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id)))",
            p.id,
            alias,
            now,
            c.id,
            now - 45,
            p.u,
            p.lang,
            p.u,
            p.u,
            ...(p.preferred ? [p.id] : []),
            p.id,
            wave,
            p.id,
          ),
        );
      }
      if (tx.length) await db.batch(tx);
    }
  }
  // Pull one adaptive invitation while a visible, unanswered question is open.
  // The INSERT repeats all authorization and wave checks to handle concurrent tabs.
  async function offerWhileWaiting(root) {
    const source = (ranked = false) => `from users as viewer
      join prompts as own on own.id=? and own.u=viewer.id
      ${ranked ? "cross join json_each(?) pick cross join prompts on prompts.id=json_extract(pick.value,'$[0]')" : "cross join prompts"}
      where viewer.id=? and viewer.active=1 and viewer.mode='ask'
      and own.closed=0 and own.expires>unixepoch() and not exists(select 1 from responses where p=own.id)
      and prompts.u<>viewer.id and prompts.closed=0 and prompts.expires>unixepoch()
      and not exists(select 1 from composing t join assignments i on i.p=t.p and i.u=t.u and i.skip=0 where t.p=prompts.id and t.until_ts>unixepoch() and t.started>unixepoch()-7 and not exists(select 1 from blocks where (u=t.u and v=prompts.u) or (v=t.u and u=prompts.u)))
      and prompts.kind='adaptive' and instr(','||viewer.lang||',',','||prompts.lang||',')>0
      and not exists(select 1 from responses where p=prompts.id)
      and not exists(select 1 from assignments where p=prompts.id and u=viewer.id)
      and not exists(select 1 from assignments a cross join prompts z on z.id=a.p
         where a.u=viewer.id and a.skip=0 and z.closed=0 and z.expires>unixepoch()
         and not exists(select 1 from responses r where r.p=a.p and (z.kind='adaptive' or r.u=a.u)))
      and not exists(select 1 from blocks where (u=viewer.id and v=prompts.u) or (v=viewer.id and u=prompts.u))
      and ${safeQuote("prompts.id", "viewer.id")}
      and (select count(*) from assignments where p=prompts.id and skip=0) <
       case when prompts.created>unixepoch()-15 then 3 when prompts.created>unixepoch()-45 then 6 else 10 end`;
    const candidates = await all(
      `select prompts.id,prompts.tag,prompts.lang,length(prompts.body)<=140 brief,${takenAliases},
     exists(select 1 from follow_routes f where f.child=prompts.id and f.preferred=viewer.id) returningHere,
     ${queueTier("prompts.")} tier
     ${source()} order by returningHere desc,tier,
      case when prompts.created<=unixepoch()-1800 then prompts.created end,
      exists(select 1 from waiting_first where pending=prompts.id) desc,
      case when prompts.created<=unixepoch()-120 then prompts.created end,random() limit 12`,
      root,
      u,
    );
    if (!candidates.length) return;
    if (candidates.length > 1) {
      const history = JSON.parse(
        (await one("select signals from routing_stats where u=?", u))
          ?.signals ?? "[]",
      );
      // Only break close ties within the existing language, safety and urgency tiers.
      const skipped = history.filter((h) => h[3]).slice(0, 2);
      const avoid =
        skipped.length === 2 && history.slice(0, 2).every((h) => h[3])
          ? new Set(skipped.flatMap((h) => tokenize(h[0])))
          : null;
      const starter = !history.some((h) => h[4]);
      for (const p of candidates)
        p.rank =
          score(
            {
              tags: me.tags,
              count: 0,
              total: 0,
              answered: 0,
              received: 0,
              busy: 0,
              cap: 1,
            },
            p.tag,
          ) +
          affinity(history, p.tag, p.lang, p.brief) +
          (p.brief ? (starter ? 0.06 : 0.015) : 0) -
          (avoid && tokenize(p.tag).some((k) => avoid.has(k)) ? 0.06 : 0);
      candidates.sort(
        (a, b) =>
          b.returningHere - a.returningHere ||
          a.tier - b.tier ||
          (a.tier === -3 ? 0 : b.rank - a.rank),
      );
    }
    // Sign a bounded shortlist. Select exactly one still-eligible question
    // inside the write. Prefer fresh coverage within equal urgency, then
    // preserve the scored order. No participant IDs cross the wire.
    const key = await routingKey(secret);
    const choices = await Promise.all(
      candidates.map(async (p) => [
        p.id,
        await aliasFor(p)(
          u,
          hex(
            await crypto.subtle.sign("HMAC", key, enc.encode(p.id + ":" + u)),
          ),
        ),
        p.returningHere,
        p.tier,
      ]),
    );
    await sql(
      `insert or ignore into assignments select prompts.id,viewer.id,json_extract(pick.value,'$[1]'),?,0 ${source(true)}
       and not exists(select 1 from assignments a where a.p=prompts.id and a.alias=json_extract(pick.value,'$[1]'))
       order by json_extract(pick.value,'$[2]') desc,json_extract(pick.value,'$[3]'),
       case when json_extract(pick.value,'$[3]')=-3 then pick.key end,
       exists(select 1 from waiting_first where pending=prompts.id) desc,pick.key limit 1`,
      now,
      root,
      JSON.stringify(choices),
      u,
    ).run();
  }
  const earnedSQL =
    "exists(select 1 from movements where dst=? and kind='mine')";
  const aged = me.created <= now - day;
  // Two introductory base fees during the first day. Extras are never waived.
  const introductory =
    "not exists(select 1 from prompts where u=? limit 1 offset 1)";
  async function userFee(fee) {
    if (!fee || aged || pressure) return fee;
    return (await one("select 1 where " + introductory, u)) ? 0 : fee;
  }

  async function lookup(ids) {
    if (!ids.length) return new Map();
    const list = JSON.stringify([...new Set(ids)]);
    const rows = await all(
      "select r.id,r.u author,r.body a,p.body q from responses r join prompts p on p.id=r.p where r.id in(select value from json_each(?)) union all select id,author,a,q from dag_seed where id in(select value from json_each(?))",
      list,
      list,
    );
    return new Map(rows.map((r) => [r.id, r]));
  }
  function renderPath(refs, visible, map) {
    return JSON.stringify(
      visible.flatMap(([i, q, a]) => {
        const r = map.get(refs[i]);
        if (!r?.q || !r.a) fail("REFRESH_CONTEXT", 409);
        return [
          q === null ? r.q : r.q.slice(0, q - 1) + "…",
          a === null ? r.a : r.a.slice(0, a - 1) + "…",
        ];
      }),
    );
  }
  function encodePath(refs, turns, stored, indices, items) {
    return [
      JSON.stringify(stored.map((i) => refs[i])),
      JSON.stringify(
        indices.map((i, n) => [
          stored.indexOf(i),
          ...turns[i].map((v, j) =>
            v === items[n * 2 + j] ? null : items[n * 2 + j].length,
          ),
        ]),
      ),
    ];
  }
  async function branch(rid, parent) {
    const row = await one(
      `select r.u,r.body reply,p.body question,p.lang,p.tag,p.context,f.preferred,fc.authors,fc.trimmed,
 cp.tier,cp.pins,cp.overflow,cp.lost,dp.refs,dp.visible
 from responses r join prompts p on p.id=r.p
 left join follow_routes f on f.child=p.id left join follow_context fc on fc.child=p.id
 left join dag_paths dp on dp.child=p.id left join context_plans cp on cp.child=p.id
 where r.id=? and p.id=? and p.u=? and p.kind!='follow' and p.closed=0 and p.expires>unixepoch()
 and not exists(select 1 from blocks where (u=p.u and v=r.u) or (v=p.u and u=r.u))`,
      rid,
      parent,
      u,
    );
    if (!row) fail("NOT_FOUND", 404);
    if (row.refs) {
      const refs = JSON.parse(row.refs),
        visible = JSON.parse(row.visible),
        map = await lookup(refs);
      const turns = refs.map((id) => {
        const r = map.get(id);
        if (!r?.q || !r.a) fail("REFRESH_CONTEXT", 409);
        return [r.q, r.a];
      });
      const sources = refs.map((id) => map.get(id).author);
      row.context = renderPath(refs, visible, map);
      row.authors = JSON.stringify(visible.map(([i]) => sources[i]));
      return {
        row,
        turns: [...turns, [row.question, row.reply]],
        sources: [...sources, row.u],
        refs: [...refs, rid],
        visibleRefs: [...visible.map(([i]) => refs[i]), rid],
        tier: row.tier ?? 0,
        pins: JSON.parse(row.pins || "[]"),
        lost: !!(row.lost ?? row.trimmed),
      };
    }
    const entries = row.preferred ? JSON.parse(row.context) : [];
    const sources = row.preferred
      ? row.authors
        ? JSON.parse(row.authors)
        : [row.preferred]
      : [];
    if (entries.length !== sources.length * 2) fail("INVALID_INPUT");
    const turns = sources.map((_, i) => entries.slice(i * 2, i * 2 + 2));
    for (const [pos, pair, author, replace] of JSON.parse(
      row.overflow || "[]",
    )) {
      turns.splice(pos, replace ? 1 : 0, pair);
      sources.splice(pos, replace ? 1 : 0, author);
    }
    const seeds = turns.map(([q, a], i) => [
      "legacy:" + parent + ":" + i,
      q,
      a,
      sources[i],
    ]);
    const hidden = new Set(
      JSON.parse(row.overflow || "[]")
        .filter((x) => !x[3])
        .map((x) => x[0]),
    );
    const refs = seeds.map((x) => x[0]);
    const visibleRefs = refs.filter((_, i) => !hidden.has(i));
    turns.push([row.question, row.reply]);
    sources.push(row.u);
    return {
      row,
      seeds,
      refs: [...refs, rid],
      visibleRefs: [...visibleRefs, rid],
      turns,
      sources,
      tier: row.tier ?? 0,
      pins: JSON.parse(row.pins || "[]"),
      lost: !!(row.lost ?? row.trimmed),
    };
  }
  if (!post) {
    if (path === "context/path") {
      const { turns, pins, tier, lost } = await branch(
        id.parse(url.searchParams.get("r")),
        id.parse(url.searchParams.get("p")),
      );
      return json({ turns, pins, tier, lost });
    }
    if (path === "blocks") {
      const list = await all("select v from blocks where u=?", u);
      return json({
        blocks: await Promise.all(
          list.map(async (x) => ({
            blockRef: await mac(secret, "blocked:" + u + ":" + x.v),
          })),
        ),
      });
    }
    if (path !== "sync/events") fail("NOT_FOUND", 404);
    // Previously paused clients resume on the question screen, never in the responder pool.
    if (me.mode === "idle" && req.headers.get("X-NE3XS-UI") === "simple") {
      await sql(
        "update users set mode='ask',seen=0 where id=? and mode='idle'",
        u,
      ).run();
      me.mode = "ask";
      me.seen = 0;
    }
    const market = await prices();
    const waitFor = url.searchParams.get("wait");
    const waiting =
      me.mode === "ask" && id.safeParse(waitFor).success && pressure < 3;
    const working = url.searchParams.get("work") === "1";
    const ack = Number(url.searchParams.get("cursor")) || 0;
    const heartbeat =
      me.seen <= now - (me.mode === "answer" || waiting || working ? 5 : 15);
    // This checkpoint lives only on a single server-side socket. A revision
    // supplied in request headers can never authorize this shortcut.
    const checkpoint = env.stream;
    const stamp =
      checkpoint &&
      JSON.stringify([
        sid,
        me.stream_rev,
        me.writing,
        me.mode,
        me.cap,
        me.tags,
        me.lang,
        me.erased,
        me.incoming,
        market.fee,
        market.premium,
        aged,
        pressure,
      ]);
    if (
      !heartbeat &&
      checkpoint &&
      checkpoint.stamp === stamp &&
      checkpoint.waitFor === waitFor &&
      checkpoint.cursor === ack &&
      now < checkpoint.until
    ) {
      return json({ unchanged: true, serverTime: Date.now() });
    }
    if (heartbeat) {
      // Events invalidate full authorized snapshots. Other devices reconstruct from source.
      const writes = [sql("update users set seen=? where id=?", now, u)];
      if (Number.isSafeInteger(ack) && ack > 0)
        writes.push(
          sql(
            "delete from user_events where u=? and id<=? and at<=?",
            u,
            ack,
            now - 60,
          ),
        );
      // Sample only foreground activity, no keystrokes, no additional requests.
      if (working)
        writes.push(
          sql(
            `insert into daily_scratch(d,u,t)
        values(date(?,'unixepoch','+9 hours'),?,?) on conflict(d,u) do update
        set s=s+iif(excluded.t-t between 1 and 15,excluded.t-t,0), t=excluded.t
        where excluded.t>t`,
            now,
            u,
            now,
          ),
        );
      writes.push(
        sql(
          "insert into config values('gc',?) on conflict(k) do update set v=excluded.v where v<=? returning v",
          now + 900,
          now,
        ),
        sql(
          `select 1 where exists(select 1 from users where mode='answer' and seen>=? and active=1)
          and exists(select 1 from prompts where ${open} and kind!='follow' and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id)))`,
          now - 45,
        ),
      );
      const pulse = await db.batch(writes);
      if (pulse.at(-2).results.length) {
        const usage = pulse.at(-2).meta?.size_after ?? preflightSize ?? null;
        await db.batch([
          sql(
            "delete from daily_scratch where d<date(?,'unixepoch','+9 hours')",
            now - 3600,
          ),
          sql(
            "insert or replace into storage_checks values(1,?,?,?)",
            now,
            usage,
            usage == null
              ? null
              : ([90, 80, 70].find((x) => usage >= (10000000000 * x) / 100) ??
                  0),
          ),
          // Closed calendar months only. Roll-up and removal share the GC transaction.
          sql(
            `insert into owner_monthly(month_jst,active_days,responder_days,two_plus_days,three_plus_days,questions,answered,within_30s,within_60s,first_seconds,seconds,replies)
            select substr(day_jst,1,7),sum(dau),sum(responders),sum(two_plus),sum(three_plus),sum(questions),sum(answered),sum(within_30s),sum(within_60s),sum(first_seconds),sum(seconds),sum(replies)
            from owner_daily where day_jst<date(?,'unixepoch','+9 hours','start of month','-3 months') group by 1`,
            now,
          ),
          sql(
            "delete from owner_daily where day_jst<date(?,'unixepoch','+9 hours','start of month','-3 months')",
            now,
          ),
          sql("delete from composing where until_ts<=?", now),
          sql("delete from waiting_first where until_ts<=?", now),
          refund("closed=1 or expires<=?", now),
          sql(
            "delete from dag_paths where child in(select id from prompts where expires<?)",
            now - day,
          ),
          sql(
            "delete from dag_seed where id not in(select e.value from dag_paths d,json_each(d.refs) e)",
          ),
          sql(
            "update prompts set context='[]' where expires<? and context!='[]'",
            now - day,
          ),
          sql(
            "update prompts set body='' where expires<? and body!='' and id not in(select r.p from dag_paths d,json_each(d.refs) e join responses r on r.id=e.value)",
            now - day,
          ),
          sql(
            "update responses set body='' where body!='' and p in(select id from prompts where expires<?) and id not in(select e.value from dag_paths d,json_each(d.refs) e)",
            now - day,
          ),
          ...["sessions", "challenges", "limits", "peer_links"].map((t) =>
            sql("delete from " + t + " where expires<?", now),
          ),
          sql(
            "delete from follow_context where child in (select id from prompts where expires<?)",
            now - day,
          ),
          sql(
            "delete from context_plans where child in (select id from prompts where expires<?)",
            now - day,
          ),
          // Roll up only fully scrubbed, unreferenced threads, in the same atomic batch.
          sql(
            `insert into retirement select id from prompts where expires<? and body='' and not exists(select 1 from responses r where r.p=prompts.id and r.body!='') order by expires limit 500`,
            now - 2 * day,
          ),
          sql(`insert into retired_stats select a.u,count(r.rating),coalesce(sum(r.rating),0),count(distinct a.p),count(distinct r.p)
            from assignments a left join responses r on r.p=a.p and r.u=a.u where a.p in(select p from retirement) group by a.u
            on conflict(u) do update set rated=rated+excluded.rated,total=total+excluded.total,received=received+excluded.received,answered=answered+excluded.answered`),
          sql("delete from branches where child in(select p from retirement)"),
          sql("delete from responses where p in(select p from retirement)"),
          sql("delete from assignments where p in(select p from retirement)"),
          sql("delete from prompts where id in(select p from retirement)"),
          sql("delete from retirement"),
          sql("delete from support where at<=?", now - 30 * day),
          sql("delete from review_sessions where until_ts<=?", now),
          sql("delete from reports where at<=?", now - 30 * day),
          sql(
            "update users set net=null where net is not null and created<?",
            now - day,
          ),
          sql("delete from user_events where at<?", now - day),
          sql("delete from idempotency_keys where at<?", now - 2 * day),
        ]);
      }
      // Preserve global sweeps while avoiding a candidate scan on a drained queue.
      if (pulse.at(-1).results.length) await dispatch();
    }
    // A confirmed first post and a switch to another unanswered prompt do not
    // wait for the next presence tick. Both use the same guarded offer path.
    if (
      waiting &&
      (heartbeat ||
        (env.stream && (env.stream.refill || env.stream.waitFor !== waitFor)) ||
        (!env.stream && req.headers.get("X-NE3XS-Offer") === "1"))
    )
      await offerWhileWaiting(waitFor);
    if (checkpoint) checkpoint.refill = false;
    // One round trip and one authorized read snapshot for all independent rows.
    const [
      prompts,
      replies,
      [wallet],
      history,
      events,
      invitations,
      keyRows,
      waivers,
    ] = (
      await db.batch([
        sql(
          "select id,body,context,lang,tag,kind,(kind='adaptive' and exists(select 1 from responses where p=prompts.id)) covered,coalesce((select a.at-prompts.created from assignments a where a.p=prompts.id and a.u=? and prompts.kind='adaptive' and a.at>=prompts.created+15),0) rescue,(select refs from dag_paths where child=prompts.id) dagRefs,(select visible from dag_paths where child=prompts.id) dagVisible,coalesce((select tier from context_plans where child=prompts.id),0) level,(select visible_pins from context_plans where child=prompts.id) pinned,coalesce((select trimmed from follow_context where child=prompts.id),0) trimmed,exists(select 1 from follow_routes where child=prompts.id) continuation,exists(select 1 from follow_routes where child=prompts.id and preferred=?) returningToMe,expires,closed,created,exists(select 1 from assignments where p=prompts.id and skip=0) delivered,(select parent from branches where child=prompts.id and author=?) parent,u=? mine," +
            escrow +
            " bounty from prompts where prompts.id in (select id from prompts where u=? union all select p from assignments where u=? and skip=0) and " +
            access +
            " and expires>? order by (closed=0 and expires>unixepoch() and u<>? and not exists(select 1 from responses already where already.p=prompts.id and (prompts.kind='adaptive' or already.u=?))) desc,created desc,rowid desc limit 40",
          u,
          u,
          u,
          u,
          u,
          u,
          u,
          u,
          u,
          u,
          now - day,
          u,
          u,
        ),
        sql(
          "select r.id,r.p,r.body,r.rating,r.ask,r.at,a.alias,exists(select 1 from follow_routes where child=r.p and preferred=r.u) previousRespondent,r.u=? mine from responses r join assignments a on a.u=r.u and a.p=r.p join prompts on prompts.id=r.p where prompts.expires>? and prompts.id in (select id from prompts where u=? union all select p from assignments where u=? and skip=0) and " +
            access +
            " and (prompts.u=? or r.u=?) and not exists(select 1 from blocks where (u=? and v=r.u) or (v=? and u=r.u)) order by r.at desc limit 300",
          u,
          now - day,
          u,
          u,
          u,
          u,
          u,
          u,
          u,
          u,
          u,
          u,
        ),
        sql(
          `select coalesce((select sum(amount) from movements where dst=?),0)
                  -coalesce((select sum(amount) from movements where src=?),0) balance,
            coalesce((select sum(${escrow}) from prompts where u=?),0) reserved,
            case when ? then 1 else ${earnedSQL} end unlocked`,
          u,
          u,
          u,
          +aged,
          u,
        ),
        sql(
          "select kind,at,case when dst=? then amount else -amount end delta from movements where src=? or dst=? order by at desc limit 25",
          u,
          u,
          u,
        ),
        sql(
          "select id,p from user_events where u=? and id>? order by id limit 100",
          u,
          Number(url.searchParams.get("cursor")) || 0,
        ),
        sql(
          "select 1 from peer_links where dst=? and expires>? and phase in ('invite','https_invite') limit 1",
          u,
          now,
        ),
        sql("select id from keys where u=?", u),
        market.fee > 0 && !aged && !pressure
          ? sql("select 1 where " + introductory, u)
          : sql("select 1 where 0"),
      ])
    ).map((row) => row.results);
    const paths = [];
    for (const p of prompts) {
      if (me.writing && p.mine && p.id === waitFor && !p.covered)
        p.writing = true;
      if (p.rescue) p.rescue = bonus(p.rescue);
      if (p.dagRefs)
        paths.push([p, JSON.parse(p.dagRefs), JSON.parse(p.dagVisible)]);
      delete p.dagRefs;
      delete p.dagVisible;
    }
    const selected = await lookup(
      paths.flatMap(([, refs, v]) => v.map(([i]) => refs[i])),
    );
    for (const [p, refs, v] of paths) {
      // An erased quote must not prevent unrelated conversations from syncing.
      // Preserve pairs and realign pin indices after removing missing turns.
      const pins = JSON.parse(p.pinned || "[]"),
        kept = [],
        positions = [];
      for (const [index, entry] of v.entries()) {
        const r = selected.get(refs[entry[0]]);
        if (!r?.q || !r.a) {
          p.trimmed = 1;
          continue;
        }
        if (pins.includes(index)) positions.push(kept.length);
        kept.push(entry);
      }
      if (kept.length !== v.length) p.pinned = JSON.stringify(positions);
      p.context = renderPath(refs, kept, selected);
    }
    const state = {
      premium: market.premium,
      fee: waivers.length ? 0 : market.fee,
      incoming: !!invitations.length,
      pressure,
      serverTime: Date.now(),
      local: await mac(secret, "local:" + u),
      prompts,
      replies,
      events,
      balance: wallet.balance,
      reserved: wallet.reserved,
      transferUnlocked: !!wallet.unlocked,
      history,
      keys: keyRows.map((k) => k.id),
      mode: me.mode,

      lang: me.lang,
      tags: me.tags,
      cap: me.cap,
    };
    if (checkpoint) {
      // Never reuse a checkpoint across cursor gaps, TTL or a new connection.
      checkpoint.stamp = events.length < 100 ? stamp : null;
      checkpoint.waitFor = waitFor;
      checkpoint.cursor = events.at(-1)?.id || ack;
      checkpoint.until = Math.min(
        now + 5,
        ...prompts.map((p) => (p.expires > now ? p.expires : p.expires + day)),
      );
    }
    if (req.headers.has("X-NE3XS-Revision")) {
      const tag = await hash(
        JSON.stringify({ ...state, serverTime: 0, events: [] }),
      );
      if (!events.length && req.headers.get("X-NE3XS-Revision") === tag)
        return json({ unchanged: true, serverTime: state.serverTime });
      return json({ ...state, revision: tag });
    }
    return json(state);
  }
  if (path === "logout") {
    await sql("delete from sessions where id=?", sid).run();
    return json({}, 200, cookie("", 0));
  }
  const key = id.parse(req.headers.get("Idempotency-Key")),
    h = writeHash ?? (await hash(path + JSON.stringify(b)));
  const replay = async () => {
    let old = await one(
      "select h,result from idempotency_keys where u=? and k=?",
      u,
      key,
    );
    if (old && old.h !== h) fail("KEY_CONFLICT", 409);
    return old ? json(JSON.parse(old.result)) : null;
  };
  if (previous) {
    if (previous.h !== h) fail("KEY_CONFLICT", 409);
    return json(JSON.parse(previous.result));
  }
  let result = { ok: true },
    direct = null,
    tx = [];
  if (
    env.FF_EMP_MUTATIONS_PAUSED === "true" &&
    (["tip", "release", "rate", "close"].includes(path) ||
      (path === "prompt" && quote(b) + b.bounty > 0))
  )
    fail("EMP_MUTATIONS_PAUSED", 503);
  const event = (v, p) =>
    sql("insert into user_events(u,p,at) values(?,?,?)", v, p, now);
  if (path === "mode") {
    // Legacy clients may still send cap. The new UI starts with three slots,
    // expanding only for responders who already handle multiple questions.
    const capacity =
      b.cap ??
      (b.mode === "answer"
        ? Math.min(
            5,
            3 +
              Math.floor(
                (
                  await one(
                    "select count(distinct p) n from responses where u=? and at>?",
                    u,
                    now - 900,
                  )
                ).n / 3,
              ),
          )
        : 3);
    tx.push(
      sql(
        "update users set mode=?,lang=?,tags=?,cap=?,seen=0 where id=?",
        b.mode,
        b.lang.join(","),
        b.tags,
        capacity,
        u,
      ),
    );
  }
  if (path === "remove")
    tx.push(
      sql(
        "delete from keys where u=? and id=? and (select count(*) from keys where u=?)>1",
        u,
        b.key,
        u,
      ),
      guard("changes()=1"),
      clear,
    );
  if (["tip", "release"].includes(path) || b.bounty) {
    if (!aged && !(await one("select 1 where " + earnedSQL, u)))
      fail("TRANSFER_LOCKED", 403);
  }
  if (path === "prompt") {
    if (
      (!b.ultra &&
        (b.context.length > 64 ||
          enc.encode(b.context.join("")).length > 65536)) ||
      enc.encode(b.context.join("")).length > 131072 ||
      (b.kind === "multicast" && b.n > 10)
    )
      fail("CONTEXT_OR_FANOUT");
    // Reject legacy exclusive clients. Their send dialog promised a single recipient.
    let savedPath = null,
      savedPlan = null,
      upgrade = 0;
    if (b.plan && (!b.follow || !b.inherit)) fail("INVALID_INPUT");
    let target = null,
      authors = [],
      trimmed = false;
    if (b.follow) {
      if (
        !b.parent ||
        b.kind !== "adaptive" ||
        b.context.length ||
        b.bounty ||
        b.priority ||
        b.days !== 1 ||
        b.n !== 3
      )
        fail("INVALID_INPUT");
      const pathData = await branch(b.follow, b.parent);
      target = pathData.row;
      if (pathData.seeds?.length && (b.plan || b.inherit))
        tx.push(
          sql(
            `insert or ignore into dag_seed select json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]') from json_each(?)`,
            JSON.stringify(pathData.seeds),
          ),
        );
      if (b.plan) {
        const { turns, sources, tier, lost } = pathData;
        const requested = b.plan.tier;
        upgrade = levels[requested].cost - levels[tier].cost;
        if (upgrade < 0 || upgrade !== b.plan.price) fail("INVALID_INPUT");
        if (upgrade && env.FF_EMP_MUTATIONS_PAUSED === "true")
          fail("EMP_MUTATIONS_PAUSED", 503);
        const chosen = planContext(turns, b.plan.pins, requested);
        if (!chosen) fail("PIN_LIMIT");
        authors = chosen.indices.map((i) => sources[i]);
        b.context = chosen.items;
        trimmed = lost || chosen.trimmed;
        savedPath = encodePath(
          pathData.refs,
          turns,
          chosen.stored,
          chosen.indices,
          chosen.items,
        );
        savedPlan = [
          requested,
          JSON.stringify(chosen.storedPins),
          JSON.stringify(chosen.visiblePins),
          "[]",
          +(lost || chosen.stored.length < turns.length),
        ];
      } else {
        if (target.tier || pathData.pins.length) fail("REFRESH_CONTEXT", 409);
        // Older dialogs promised to share only the immediate pair.
        const inherit = b.inherit && target.preferred;
        const previous = inherit ? JSON.parse(target.context) : [];
        const sources = inherit
          ? target.authors
            ? JSON.parse(target.authors)
            : [target.preferred]
          : [];
        if (previous.length !== sources.length * 2) fail("INVALID_INPUT");
        const window = windowFor(
          previous,
          target.question,
          target.reply,
          !!(inherit && target.trimmed),
        );
        sources.push(target.u);
        authors = window.pairs.map((i) => sources[i]);
        if (!inherit || !target.overflow || target.overflow === "[]") {
          const refs = inherit ? pathData.visibleRefs : [b.follow];
          const turns = refs.map(
            (id) => pathData.turns[pathData.refs.indexOf(id)],
          );
          savedPath = encodePath(
            refs,
            turns,
            window.pairs,
            window.pairs,
            window.items,
          );
        }
        b.context = window.items;
        trimmed = window.trimmed;
      }
      b.lang = target.lang;
      b.tag = target.tag;
    }
    let p = (result.id = uuid()),
      cost = target ? upgrade : quote(b);
    if (pressure >= 3) fail("BUDGET_PAUSE", 429);
    const market = await prices();
    const fee = await userFee(market.fee);
    if (fee !== market.fee) tx.push(guard(introductory, u), clear);

    const charge = target ? Math.ceil(fee / 2) : fee;
    if ((b.fee ?? 0) !== charge) fail("PRICE_CHANGED", 409);
    if (charge && env.FF_EMP_MUTATIONS_PAUSED === "true")
      fail("EMP_MUTATIONS_PAUSED", 503);
    cost += charge;
    const size =
      preflightSize ??
      (await sql("select 1 as ready").all()).meta?.size_after ??
      0;
    const fill = size / 10000000000;
    if (fill >= 0.9) fail("QUEUE_SATURATED", 429);
    if (fill >= 0.8 && enc.encode(b.context.join("")).length > 16384)
      fail("CONTEXT_REDUCED", 429);
    let n = {
      adaptive: 10,
      unicast: 1,
      broadcast: b.n > 15 ? 30 : 15,
      multicast: b.n,
    }[b.kind];
    // The queue_ceiling trigger guards the actual INSERT, including races.
    // The immutable fields and initial wave are already known. Authorization,
    // capacity, closure and early stop are rechecked inside each INSERT.
    result.created = now;
    result.expires =
      now + (fill >= 0.7 && b.days === 1 ? day / 2 : b.days * day);
    direct = {
      id: p,
      u,
      kind: b.kind,
      lang: b.lang,
      tag: b.tag,
      brief: +([...b.body].length <= 140),
      preferred: target?.u,
      occupied: 0,
      wave: b.kind === "adaptive" ? 3 : n,
    };
    tx.push(
      sql(
        "insert into prompts values(?,?,?,?,?,?,?,?,?,?,?,0)",
        p,
        u,
        b.body,
        savedPath ? "[]" : JSON.stringify(b.context),
        b.lang,
        b.tag,
        b.kind,
        n,
        b.priority,
        now,
        result.expires,
      ),
    );
    if (b.parent) {
      tx.push(
        guard("exists(select 1 from prompts where id=? and u=?)", b.parent, u),
        clear,
        sql("insert into branches values(?,?,?)", p, b.parent, u),
      );
    }
    if (target) {
      tx.push(
        guard(
          `exists(select 1 from prompts orig join responses rr on rr.p=orig.id
        join users usr on usr.id=rr.u where orig.id=? and orig.u=? and rr.id=? and rr.u=? and usr.active=1
        and orig.kind!='follow' and orig.closed=0 and orig.expires>unixepoch()
        and not exists(select 1 from blocks where (u=orig.u and v=rr.u) or (v=orig.u and u=rr.u)))`,
          b.parent,
          u,
          b.follow,
          target.u,
        ),
        clear,
        sql(
          "insert into follow_routes(child,preferred) values(?,?)",
          p,
          target.u,
        ),
        sql(
          "insert into follow_context(child,authors,trimmed) values(?,?,?)",
          p,
          JSON.stringify(savedPath ? [...new Set(authors)] : authors),
          +trimmed,
        ),
        guard(safeQuote("?", "?"), u, u, p),
        clear,
      );
    }
    if (savedPath)
      tx.push(sql("insert into dag_paths values(?,?,?)", p, ...savedPath));
    if (savedPlan)
      tx.push(
        sql(
          "insert into context_plans(child,tier,pins,visible_pins,overflow,lost) values(?,?,?,?,?,?)",
          p,
          ...savedPlan,
        ),
      );
    if (cost) tx.push(move(u, "sink", cost * M, "utility", p));
    if (b.bounty) tx.push(move(u, "esc:" + p, b.bounty * M, "reserve", p));
    tx.push(event(u, p));
  }
  if (b.p || b.r) {
    let r = b.r ? await one("select * from responses where id=?", b.r) : null;
    if (b.r && (!r || (b.p && r.p !== b.p))) fail("NOT_FOUND", 404);
    let p =
      path === "reply"
        ? replyParent
        : await one(
            "select * from prompts where id=? and " + access,
            b.p || r.p,
            u,
            u,
            u,
            u,
          );
    if (!p) fail("NOT_FOUND", 404);
    let owner = p.u === u;
    if (!owner && r && r.u !== u) fail("NOT_FOUND", 404);
    if (["report", "block"].includes(path)) {
      let target = owner ? r?.u : p.u;
      if (!target || target === u) fail("INVALID_TARGET");
      const reportId = uuid();
      if (path === "report")
        tx.push(
          sql(
            "insert into audit_logs(actor,action,ref,at) values(?,'report',?,?)",
            u,
            reportId,
            now,
          ),
        );
      tx.push(
        path === "block"
          ? sql("insert or ignore into blocks values(?,?)", u, target)
          : sql(
              "insert into reports values(?,?,?,?,?,?,0)",
              reportId,
              u,
              target,
              b.reason,
              owner ? r.body : p.body,
              now,
            ),
      );
    } else if (path === "skip" || path === "reply") {
      if (owner) fail("FORBIDDEN", 403);
      if (path === "skip")
        tx.push(
          sql("update assignments set skip=1 where p=? and u=?", p.id, u),
          sql("update users set seen=0 where id=? and mode='ask'", u),
        );
      else {
        result.id = uuid();
        result.at = now;
        tx.push(
          sql(
            "insert into responses select ?,?,?,?, ?,null,? from prompts where id=? and " +
              open +
              " and " +
              access +
              " and (select count(*) from responses where p=? and u=?)<10 and not exists(select 1 from responses where p=? and u=? and at>?)",
            result.id,
            p.id,
            u,
            b.body,
            result.at,
            b.ask,
            p.id,
            u,
            u,
            u,
            u,
            p.id,
            u,
            p.id,
            u,
            now - 5,
          ),
          guard("changes()=1"),
          clear,
          event(p.u, p.id),
        );
      }
    } else {
      if (!owner) fail("FORBIDDEN", 403);
      if (path === "close")
        tx.push(
          sql("update prompts set closed=1 where id=?", p.id),
          refund("id=?", p.id),
        );
      else {
        let v = r.u;
        tx.push(
          guard(
            "exists(select 1 from users where id=? and active=1) and not exists(select 1 from blocks where (u=? and v=?) or (v=? and u=?))",
            v,
            u,
            v,
            u,
            v,
          ),
          clear,
        );
        if (path === "rate") {
          tx.push(sql("update responses set rating=? where id=?", b.q, r.id));
          if (b.q >= 4 && [...r.body.replace(/[\s\p{P}]/gu, "")].length >= 12) {
            let d = (await sample(db, now, pressure)).factor;
            // Assignment time, not reply time: waiting to send never earns a bonus.
            const rescue =
              p.kind === "adaptive" &&
              (await one(
                "select a.at from assignments a where a.p=? and a.u=? and a.at>=? and ?=(select id from responses where p=a.p order by rowid limit 1)",
                p.id,
                v,
                p.created + 15,
                r.id,
              ));
            let cap = reward(
              tokens(r.body),
              b.q,
              Math.min(3, d * (rescue ? bonus(rescue.at - p.created) : 1)),
            );
            tx.push(
              sql(
                `insert into movements select ?,'mint',?,amt,'mine',?,?,?,? from (
 select min(?,50000000-coalesce(sum(amount) filter(where p=? and dst=?),0),
 50000000000-coalesce(sum(amount) filter(where at>?),0),
 (case when (select created from users where id=?)>? then 25000000 else 200000000 end)-coalesce(sum(amount) filter(where dst=? and at>?),0)) amt,
 count(*) filter(where p=? and dst=?) burst,
 count(*) filter(where issuer=? and dst=? and at>?) pair,
 count(*) filter(where issuer=? and dst=? and at>?) rev from movements where kind='mine' and (at>? or p=?)
 ) where amt>0 and burst<2 and pair<3 and (pair<2 or rev<2)`,
                movementId(),
                v,
                p.id,
                r.id,
                now,
                u,
                cap,
                p.id,
                v,
                now - day,
                v,
                now - 3600,
                v,
                now - day,
                p.id,
                v,
                u,
                v,
                now - day,
                v,
                u,
                now - day,
                now - day,
                p.id,
              ),
            );
          }
        } else {
          if (me.created > now - 7 * day)
            tx.push(
              guard(
                "coalesce((select sum(amount) from movements where issuer=? and dst=? and kind in ('tip','release') and at>?),0)+?<=50000000",
                u,
                v,
                now - day,
                b.amount * M,
              ),
              clear,
            );
          if (path === "release")
            tx.push(
              guard(
                "exists(select 1 from prompts where id=? and " + open + ")",
                p.id,
              ),
              clear,
            );
          tx.push(
            move(
              path === "tip" ? u : "esc:" + p.id,
              v,
              b.amount * M,
              path,
              p.id,
              r.id,
            ),
          );
        }
        tx.push(event(v, p.id));
      }
    }
  }
  tx.unshift(
    sql(
      "insert into idempotency_keys values(?,?,?,?,?)",
      u,
      key,
      h,
      JSON.stringify(result),
      now,
    ),
  );
  // Check the next unserved question after inserting the reply. Bundle the
  // read into its transaction so the acknowledgement needs no extra trip.
  // Avoid compiling the ordered refill query for an empty queue. Recheck
  // inside the write batch so arrivals during preflight still get dispatched.
  let next;
  const refill = () =>
    sql(
      // Always start with undelivered IDs, even on a database without planner stats.
      `select id from waiting_first cross join prompts on prompts.id=waiting_first.pending
        where until_ts>unixepoch() and ${open}
        and kind='adaptive' and not exists(select 1 from assignments where p=prompts.id and skip=0)
        and not exists(select 1 from responses where p=prompts.id)
        and u<>? and instr(','||?||',',','||lang||',')>0
        and not exists(select 1 from assignments where p=prompts.id and u=?)
        and ${safeQuote("prompts.id", "?")}
        and ${blocked}
        order by ${queueOrder} limit 1`,
      u,
      me.lang,
      u,
      u,
      u,
      u,
      u,
    );
  if (path === "reply")
    tx.push(
      me.hasWaiting
        ? refill()
        : sql(
            "select 1 pending from waiting_first where until_ts>unixepoch() limit 1",
          ),
    );
  // A just-inserted adaptive root cannot have an assignment in its own
  // transaction. Read its shortlist in that same trip. All safety checks
  // (including fresh capacity and blocks) still run on the guarded insert.
  const preselect =
    path === "prompt" && direct?.kind === "adaptive" && !direct.preferred;
  if (preselect) tx.push(shortlist(direct, true));
  try {
    const saved = await db.batch(tx);
    if (preselect) direct.initialCandidates = saved.at(-1).results;
    if (path === "reply") next = saved.at(-1).results[0];
  } catch (e) {
    let saved = await replay();
    if (saved) return saved;
    if (
      path === "prompt" &&
      b.follow &&
      !String(e.cause || e).includes("INSUFFICIENT_EMP") &&
      /constraint/i.test(String(e.cause || e))
    )
      fail("FOLLOW_UNAVAILABLE", 409);
    throw e;
  }
  // Already committed. A later sync retries if immediate delivery fails.
  if (path === "prompt")
    await dispatch(result.id, true, direct).catch(() =>
      console.warn("First delivery deferred"),
    );
  if (path === "reply") {
    // Refill only a vacant first slot, never run the entire routing sweep on a reply.
    try {
      if (next?.pending) next = await refill().first();
      if (next) await dispatch(next.id, true);
    } catch {
      console.warn("Queue delivery deferred");
    }
  }
  if (path === "skip")
    await dispatch(b.p).catch(() => console.warn("Redispatch deferred"));
  return json(result);
}
