import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import { createInterface } from "node:readline";
let DB = database();
const objects = new Map();
const BUCKET = {
  async put(k,v){objects.set(k,Buffer.from(v))},
  async get(k){return objects.has(k)?new Response(objects.get(k)):null},
  async delete(keys){for(const k of keys)objects.delete(k)}
};
console.info=console.error;
for await (let line of createInterface({ input: process.stdin })) {
  if(line==="targets"){
    const get=s=>DB.raw.prepare(s).all().map(x=>x.body);
    console.log(JSON.stringify([
      get("select body from responses r join movements m on r.id=m.r and r.u=m.dst where m.kind='tip' and m.amount=1000000"),
      get("select body from responses r join reports m on r.u=m.v and r.body=m.snapshot"),
      get("select body from responses r join blocks b on b.v=r.u")
    ]));continue
  }
  if(line==="audit"){console.log(JSON.stringify(["users","users where active=1","keys","sessions"].map(t=>DB.raw.prepare("select count(*) n from "+t).get().n)));continue}
  if(line==="files"){console.log(JSON.stringify({objects:objects.size,rows:DB.raw.prepare("select count(*) n from post_media").get().n}));continue}
  const { url, headers, method, body, binary } = JSON.parse(line);
  const res = await api(
    new Request(url, { method, headers, body: binary ? Buffer.from(binary,"base64") : body ?? undefined }),
    { DB, BUCKET },
  );
  console.log(
    JSON.stringify({
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: binary !== undefined ? Buffer.from(await res.arrayBuffer()).toString("base64") : await res.text(),
    }),
  );
}
