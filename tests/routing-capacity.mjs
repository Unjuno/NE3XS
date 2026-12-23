import { api, reward, tokens } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
async function run(n,ratio){
const DB = database(),
  q = (s) => DB.raw.prepare(s),
  M = 1e6,
  now = Math.floor(Date.now() / 1000);
const persons = [];
const count=Math.round(n*ratio);for (let i = 0; i < n; i++) {
  const u = id(),
    token = id();
  persons.push({ u, token });
  q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
    u,
    i === 3 ? now : now - 200000,
    i >= count ? "answer" : "ask",
    now,
  );
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
  ).run(id(), u, now);
}
const [a, b, c, d] = persons;
async function call(
  who,
  path,
  body,
  key = id(),
  origin = "https://example.org",
) {
  let r = await api(
    new Request("https://example.org/api/" + path, {
      headers: {
        cookie: "__Host-ne3xs=" + who.token,
        "X-NE3XS-Client": "1",
        "content-type": "application/json",
        Origin: origin,
        "Idempotency-Key": key,
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    }),
    { DB },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = (w) => call(w, "sync/events");
const ask=persons.slice(0,count),team=persons.slice(count);
let times=[];
async function wave(list,f){
 times=[];
 const start=performance.now();
 const res=await Promise.all(list.map(async (w,i)=>{
  const t=performance.now(),v=await f(w,i);
  times.push(performance.now()-t);
  return v;
 }));
 times.sort((a,b)=>a-b);
 return [res,Math.round(times[Math.ceil(.95*times.length)-1]),Math.round(performance.now()-start)];
}
const [sent,p95]=await wave(ask,(w,i)=>call(w,'prompt',{fee:3,body:'question '+i,lang:'ja',tag:'travel',kind:'adaptive',context:[],bounty:0,priority:0,n:3,days:1}));
if(process.env.PULSE)q("update users set seen=unixepoch()-6 where mode='answer'").run();
const [feed,s95]=await wave(team,sync);
const offers=feed.map((v,i)=>[team[i],v.prompts?.find(p=>!p.mine && !p.covered)]).filter(x=>x[1]);
const chosen=[...new Map(offers.map(x=>[x[1].id,x])).values()];
const [replies,r95]=await wave(chosen,([w,p])=>call(w,'reply',{p:p.id,body:'first simulated answer',ask:0}));
const covered=q('select count(distinct p) n from assignments').get().n;
const ok=sent.filter(v=>v.status===200).length;
console.log(JSON.stringify({n,count,ok,covered,first:replies.filter(v=>v.status===200).length,p95,s95,r95,rejections:sent.filter(x=>x.status===429).length,errors:[...sent,...feed,...replies].filter(x=>x.status!==200).length}));
DB.raw.close();
}
for(const n of process.argv.slice(2).map(Number))for(const ratio of (process.env.RATIO?[Number(process.env.RATIO)]:[.2,.5,.8]))await run(n,ratio);
