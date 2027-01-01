// Local QA only. Run through flow.py, which creates an ephemeral TLS key.
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const project = pathToFileURL(process.cwd() + "/");
const { fixture } = await import(new URL("tests/fixture85.mjs", project));
const { api } = await import(new URL("nexus/api.mjs", project));
const { socket } = await import(new URL("nexus/socket.mjs", project));
import { readFileSync as read } from "node:fs";
import { checkpoint, migrateD1 } from "./schema.mjs";
import { createServer } from "node:https";
import { createInterface } from "node:readline";
const { WebSocketServer } = createRequire(new URL("package.json", project))(
  "ws",
);
const { db: DB, mf } = await fixture(checkpoint);
await migrateD1(DB);
// Store attachment bytes only in this process, never in production object storage.
const objects = new Map();
const BUCKET = {
  async put(k, v) {
    objects.set(k, new Blob([v]));
  },
  async get(k) {
    return objects.get(k);
  },
  async delete(keys) {
    for (const k of [keys].flat()) objects.delete(k);
  },
};
const env = { DB, BUCKET, batchUpgrade: true },
  sessions = new Map(),
  clients = new Map(),
  wss = new WebSocketServer({ noServer: true }),
  log = console.log;
console.log = console.info = console.error;
const lines = createInterface({ input: process.stdin });
// Closing the test browser does not cancel DB calls already in the adapter.
// Drain these before disposing the fixture, including unacknowledged frames.
const running = new Set();
async function track(job) {
  running.add(job);
  try { return await job; }
  finally { running.delete(job); }
}
// Give the unmodified Worker socket() a local WebSocketPair adapter.
const Resp = globalThis.Response;
globalThis.Response = class extends Resp {
  constructor(b, o) {
    if (o?.status === 101) return o;
    super(b, o);
  }
};
globalThis.WebSocketPair = class {
  constructor() {
    this.client = {};
    this.server = {
      accept() {},
      addEventListener: (evt, fn) => (this.client[evt] = fn),
      send: (data) => {
        const ws = this.client.ws;
        if (ws?.readyState === 1) ws.send(data);
      },
      close: (...a) => this.client.ws?.close(...a),
    };
  }
};
const cname = (h) =>
  h.cookie
    ?.split(";")
    .find((x) => x.trim().startsWith("__Host-ne3xs="))
    ?.trim();
function ip(req) {
  const i = sessions.get(cname(req.headers)) ?? +req.headers["x-qa"];
  req.headers["cf-connecting-ip"] =
    ["192.0.2.1", "198.51.100.1", "203.0.113.1", "203.0.113.2"][i] ??
    "192.0.2.200";
  return i;
}
const server = createServer(
  {
    key: read(process.argv[2] + "/key"),
    cert: read(process.argv[2] + "/cert"),
  },
  async (req, res) => {
    try {
      const path = req.url.split("?")[0];
      if (!path.startsWith("/api/")) {
        if (path === "/favicon.ico") {
          res.writeHead(204);
          res.end();
          return;
        }
        const mime = {
          "/": "text/html",
          "/style.css": "text/css",
          "/ui.js": "text/javascript",
          "/crystal.png": "image/png",
          "/context.mjs": "text/javascript",
        }[path];
        if (!mime) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": mime + ";charset=utf-8",
          "Cache-Control": "no-store",
        });
        const file = read(
          (process.env.QA_UI || "nexus") + (path === "/" ? "/index.html" : path),
        );
        // Match worker/index.ts. A guest must not attempt a signed-in
        // socket and enter retry backoff before Passkey registration.
        const guest =
          path === "/" &&
          !/(?:^|; *)__Host-ne3xs=[a-f0-9-]+/.test(req.headers.cookie || "");
        res.end(
          guest
            ? file.toString().replace('<body class="guest">', '<body class="guest" data-guest>')
            : file,
        );
        return;
      }
      const i = ip(req),
        buf = [];
      for await (const b of req) buf.push(b);
      const r = await track(api(
        new Request("https://" + req.headers.host + req.url, {
          headers: req.headers,
          method: req.method,
          body: buf.length ? Buffer.concat(buf) : undefined,
        }),
        { ...env, meterInBatch: true },
      ));
      const cookie = r.headers.get("set-cookie");
      if (cookie) sessions.set(cname({ cookie }), i);
      const out = Buffer.from(await r.arrayBuffer());
      if (r.status >= 400 && r.status !== 401) console.error(path, r.status);
      res.writeHead(r.status, {
        ...Object.fromEntries(r.headers),
        "content-length": out.length,
      });
      res.end(out);
    } catch (e) {
      console.error(e);
      res.writeHead(500);
      res.end();
    }
  },
);
server.on("upgrade", async (req, s, h) => {
  const i = ip(req),
    r = await track(socket(
      new Request("https://" + req.headers.host + req.url, {
        headers: req.headers,
      }),
      env,
    ));
  if (r.status !== 101) {
    console.error("socket", i, r.status);
    s.destroy();
    return;
  }
  wss.handleUpgrade(req, s, h, (ws) => {
    const c = r.webSocket;
    c.ws = ws;
    clients.set(i, ws);
    ws.on("message", (b) => track(c.message({ data: b.toString() })));
    ws.on("close", () => {
      if (clients.get(i) === ws) clients.delete(i);
      c.close?.({});
    });
    ws.on("error", () => {});
  });
});
server.listen(0, "127.0.0.1", () => log(server.address().port));
for await (const line of lines) {
  // Only the local stdin control channel can fund an isolated fixture.
  if (line === "fund") {
    await DB.prepare("update users set created=unixepoch()-172800").run();
    await DB.prepare(
      "insert into movements select lower(hex(randomblob(16))),'mint',id,15000000,'grant',null,null,unixepoch(),null from users",
    ).run();
    log(true);
  } else if (line === "status") log(JSON.stringify([...clients.keys()]));
  else if (line.startsWith("cut ")) {
    const ws = clients.get(+line.split(" ")[1]);
    ws?.terminate();
    log(!!ws);
  } else if (line === "audit")
    log(
      JSON.stringify(
        await DB.prepare(
          `select
 (select count(*) from users) accounts,
 (select count(*) from prompts) prompts,
 (select count(*) from responses) answers,
 (select count(*) from movements where kind='view_reward') rewards,
 (select count(distinct r) from movements where kind='view_reward') unique_rewards,
 (select sum(delta_micro_emp) from ledger_entries) net,
 (select sum(available_micro_emp) from wallets) wallets,
 (select min(available_micro_emp) from wallets) low`,
        ).first(),
      ),
    );
}
const stopped = new Promise(resolve => server.close(resolve));
for (const w of wss.clients) w.terminate();
server.closeAllConnections();
await stopped;
await Promise.all([...running]);
await mf.dispose();
process.exit();
