// Local test only. A real TLS socket and a small WebSocketPair adapter for Node.
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { sampleSync } from "./lab-meter.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { database } from "./db.mjs";
// stdout carries the test control protocol only.
console.info = console.error;
const { WebSocketServer } = createRequire(import.meta.url)(
  process.env.WS_MODULE || "ws",
);
const burst = process.argv[4] === "burst";
const lab = process.argv[2],
  bundle = process.argv[3];
const read = (name) => readFileSync(lab + "/" + name);
const { Miniflare, convertV4MiniflareOptions } = createRequire(import.meta.url)(
  process.env.MF_MODULE || "miniflare",
);
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: true,
  outboundService: () => new Response(null,{status:403}),
  host:"127.0.0.1",
  cf:false,
  script: "export default {fetch(){return new Response('ok')}}",
  d1Databases: ["DB"],
}));
const raw = await mf.getD1Database("DB");
const worker = (await import(bundle)).default;
const seed = database().raw;
const schema = seed
  .prepare(
    "select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by rowid",
  )
  .all();
for (const type of ["TABLE", "INDEX", "VIEW", "TRIGGER"]) {
  const ddl = schema.filter(({ sql }) =>
    new RegExp("^CREATE (UNIQUE )?" + type, "i").test(sql),
  );
  for (let i = 0; i < ddl.length; i += 30)
    await raw.batch(ddl.slice(i, i + 30).map((x) => raw.prepare(x.sql)));
}
const now = Math.floor(Date.now() / 1000),
  ids = [],
  tokens = [];
for (const row of seed.prepare("select * from config").all())
  await raw
    .prepare("insert into config values(?,?)")
    .bind(...Object.values(row))
    .run();
const db = {
  raw: {
    prepare: (q) => ({
      run: (...v) =>
        raw
          .prepare(q)
          .bind(...v)
          .run(),
    }),
  },
};
for (let i = 0; i < 4; i++) {
  const id = randomUUID(),
    token = randomUUID();
  ids.push(id);
  tokens.push(token);
  await db.raw
    .prepare("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)")
    .run(id, now - 200000, i < (burst ? 1 : 2) ? "ask" : "answer", now);
  await db.raw
    .prepare("insert into sessions values(?,?,?)")
    .run(createHash("sha256").update(token).digest("hex"), id, now + 1200);
}
for (let i = 0; i < (burst ? 1 : 2); i++) {
  const p = randomUUID();
  await db.raw
    .prepare(
      "insert into prompts(id,u,body,context,lang,tag,kind,n,priority,created,expires) values(?,?,?,'[]','ja','','multicast',3,0,?,?)",
    )
    .run(
      p,
      ids[i],
      ["朝の気分転換、何をしますか？", "雨の日の楽しみ方を教えて。"][i],
      now,
      now + 900,
    );
  for (const j of burst ? [1, 2, 3] : [i + 2])
    await db.raw
      .prepare("insert into assignments values(?,?,?,?,0)")
      .run(p, ids[j], "Human #" + j.toString(16).toUpperCase().padStart(4, "0"), now);
}
const als = new AsyncLocalStorage(),
  log = [],
  links = new Map(),
  wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
function mark(kind, size = 0) {
  log.push([Date.now(), als.getStore()?.i, kind, size]);
}
const DB = sampleSync(
  raw,
  "all",
  (rows, start) => {
    log.push([
      Date.now(),
      als.getStore()?.i,
      "db",
      rows.length,
      rows.map((m) => [m?.rows_read, m?.rows_written]),
      start,
      als.getStore()?.stage,
    ]);
  },
  async () => {
    if (
      als.getStore()?.stage === "upgrade" &&
      process.env.DB_MS &&
      (!process.env.RECONNECT_ONLY || links.has(als.getStore().i))
    )
      await sleep(+process.env.DB_MS);
  },
).DB;
const owner = (req) => tokens.findIndex((x) => req.headers.cookie?.includes(x));
const origin = (req) => "https://" + req.headers.host;
const server = createServer(
  { key: read("key"), cert: read("cert") },
  async (req, res) => {
    const path = req.url.split("?")[0],
      i = owner(req);
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    await als.run({ i, stage: path }, async () => {
      const body = bytes.length ? Buffer.concat(bytes) : undefined;
      const response = await worker.fetch(
        new Request(origin(req) + req.url, {
          headers: req.headers,
          method: req.method,
          body,
        }),
        { DB },
      );
      const out = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, {
        ...Object.fromEntries(response.headers),
        "content-length": out.length,
      });
      res.end(out);
      if (path.startsWith("/api/"))
        mark(
          "http",
          Buffer.byteLength(
            req.method +
              " " +
              req.url +
              " HTTP/1.1\r\n" +
              req.rawHeaders
                .map((x, j) => (j % 2 ? x + "\r\n" : x + ": "))
                .join("") +
              "\r\n" +
              res._header,
          ) +
            (body?.length || 0) +
            out.length,
        );
    });
  },
);
const frame = (txt, mask) => {
  const n = Buffer.byteLength(txt);
  return n + 2 + (n < 126 ? 0 : n < 65536 ? 2 : 8) + (mask ? 4 : 0);
};
const Response0 = globalThis.Response;
globalThis.Response = class extends Response0 {
  constructor(body, opts) {
    if (opts?.status === 101) return opts;
    super(body, opts);
  }
};
globalThis.WebSocketPair = class {
  constructor() {
    this.client = {};
    this.server = {
      accept() {},
      addEventListener: (event, fn) => {
        this.client[event] = fn;
      },
      send: (data) => {
        const ws = this.client.ws;
        if (ws?.readyState === 1) {
          ws.send(data);
          mark("wsOut", frame(data, false));
        }
      },
      close: (...a) => this.client.ws?.close(...a),
    };
  }
};
wss.on("headers", (h, r) =>
  mark(
    "upgrade",
    Buffer.byteLength(
      h.join("\r\n") +
        "\r\n\r\nGET " +
        r.url +
        " HTTP/1.1\r\n" +
        r.rawHeaders.map((x, j) => (j % 2 ? x + "\r\n" : x + ": ")).join("") +
        "\r\n",
    ),
  ),
);
server.on("upgrade", (req, stream, head) =>
  als.run({ i: owner(req), stage: "upgrade" }, async () => {
    mark("arrival");
    if (links.has(owner(req)) && process.env.UPGRADE_MS)
      await new Promise((resolve) =>
        setTimeout(resolve, Number(process.env.UPGRADE_MS)),
      );
    mark("worker");
    const result = await worker.fetch(
      new Request(origin(req) + req.url, { headers: req.headers }),
      { DB },
    );
    if (result.status !== 101) {
      stream.destroy();
      return;
    }
    wss.handleUpgrade(req, stream, head, (ws) => {
      const client = result.webSocket;
      client.ws = ws;
      links.set(owner(req), ws);
      ws.on("error", () => {});
      ws.on("message", (buf) =>
        als.run({ i: owner(req), stage: "frame" }, () => {
          mark("wsIn", frame(buf, true));
          client.message({ data: buf.toString() });
        }),
      );
    });
  }),
);
server.listen(0, "127.0.0.1", () =>
  console.log(JSON.stringify({ tokens, port: server.address().port })),
);
for await (const line of createInterface({ input: process.stdin })) {
  if (line === "cut") {
    for (const i of burst ? [0] : [0, 1]) links.get(i)?.terminate();
    console.log("cut");
  }
  if (line === "log") console.log(JSON.stringify(log));
}
// Browser contexts close first. Allow outstanding frame work to drain.
server.close();
for (const ws of links.values()) ws.terminate();
await sleep(1000);
await mf.dispose();
process.exit();
