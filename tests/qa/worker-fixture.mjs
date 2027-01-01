import { singleWorker } from "../worker-options.mjs";
// Wrap the actual dist Worker in a local-only Miniflare module. Each dispatch
// has its own execution context. Do not add test routes or bindings to dist.
import { Miniflare, Log, LogLevel } from "miniflare";
import { readFileSync, globSync } from "node:fs";
import { database } from "../db.mjs";
const probe = `
import worker from "./index.js";
export default {
  async fetch(req, env, ctx) {
    const m={statements:0,rowsRead:0,rowsWritten:0,complete:true};
    function observe(channel,r,w) {
      if(!Number.isFinite(r)||!Number.isFinite(w))m.complete=false;
      else{m.statements++;m.rowsRead+=r;m.rowsWritten+=w}
    }
    const result=await worker.fetch(req,{DB:env.DB,BUCKET:env.BUCKET,NE3XS_TEST_OBSERVER:observe},ctx);
    if(result.status===101)return result;
    result.headers.set('x-lab-d1',JSON.stringify(m));
    return result;
  }
}`;
export async function workerFixture(checkpoint) {
  const cfg = JSON.parse(readFileSync("dist/server/wrangler.json"));
  const mf = new Miniflare(singleWorker({
    log: new Log(LogLevel.ERROR),
    host: "127.0.0.1",
    modulesRoot: "dist/server",
    modules: [
      { type: "ESModule", path: "dist/server/lab.js", contents: probe },
      ...globSync("dist/server/**/*.js").map((path) => ({
        type: "ESModule",
        path,
      })),
    ],
    compatibilityDate: cfg.compatibility_date,
    compatibilityFlags: cfg.compatibility_flags,
    d1Databases: ["DB"],
    r2Buckets: ["BUCKET"],
  }));
  const db = await mf.getD1Database("DB"),
    raw = database(null, checkpoint).raw;
  try {
    const defs = raw
      .prepare(
        "select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by case type when 'table' then 0 when 'index' then 1 when 'view' then 2 else 3 end,rowid",
      )
      .all();
    await db.batch(defs.map((x) => db.prepare(x.sql)));
    for (const { k, v } of raw.prepare("select k,v from config").all())
      await db.prepare("insert into config values(?,?)").bind(k, v).run();
    return { db, mf };
  } catch (err) {
    await mf.dispose();
    throw err;
  } finally {
    raw.close();
  }
}

// Exercise real HTTP over loopback. Keep a separate connection pool for
// replies so a burst of readers cannot block the benchmark's own writes.
import { request, Agent } from "node:http";
export async function localHttp(mf) {
  const base = await mf.ready;
  const read = new Agent({
      keepAlive: true,
      maxFreeSockets: 2048,
      timeout: 2500,
      scheduling: "fifo",
    }),
    write = new Agent({ keepAlive: true, timeout: 2000 });
  return (url, init) =>
    new Promise((resolve, reject) => {
      const req = request(
        new URL(new URL(url).pathname, base),
        {
          method: init.method,
          headers: { ...init.headers, Origin: base.origin },
          agent: init.body ? write : read,
        },
        (res) => {
          let bytes = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => (bytes += chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              bodyBytes: Buffer.byteLength(bytes),
              headers: { get: (key) => res.headers[key] },
              json() {
                if (!bytes.startsWith("{"))
                  throw Error(res.statusCode + " " + bytes.slice(0, 240));
                return JSON.parse(bytes);
              },
            }),
          );
          res.on("error", reject);
        },
      );
      req.on("error", (err) =>
        reject(
          Object.assign(err, {
            reused: req.reusedSocket,
            method: init.method,
            route: new URL(url).pathname,
          }),
        ),
      );
      req.end(init.body);
    });
}
