// Isolated adapter only. Bind the first virtual passkey to the review inbox.
import worker from "../dist/worker.mjs";
import { mac } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import { createInterface } from "node:readline";
const DB = database(),
  q = (s) => DB.raw.prepare(s);
let ref;
for await (const line of createInterface({ input: process.stdin })) {
  const { url, headers, method, body } = JSON.parse(line);
  if (!ref && q("select count(*) n from users").get().n) {
    const u = q("select id from users order by rowid limit 1").get().id;
    ref = (
      await mac(
        q("select v from secrets where k='alias'").get().v,
        "owner-binding:" + u,
      )
    ).slice(0, 24);
  }
  const res = await worker.fetch(
    new Request(url, { method, headers, body: body ?? undefined }),
    { DB, OWNER_REFERENCE: ref },
  );
  console.log(
    JSON.stringify({
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: await res.text(),
    }),
  );
}
