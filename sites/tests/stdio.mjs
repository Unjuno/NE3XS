import worker from "../dist/worker.mjs";
import { database } from "./db.mjs";
import { createInterface } from "node:readline";
let DB = database();
for await (let line of createInterface({ input: process.stdin })) {
  const { url, headers, method, body } = JSON.parse(line);
  const res = await worker.fetch(
    new Request(url, { method, headers, body: body ?? undefined }),
    { DB },
  );
  console.log(
    JSON.stringify({
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: await res.text(),
    }),
  );
}
