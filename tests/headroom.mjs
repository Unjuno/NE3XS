import { api, reward, tokens } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
import {monitor,fixed} from "../nexus/headroom.mjs";
async function run(n,ratio,auto){
const headroom=auto?monitor():{enter(){},leave(){},read(){return fixed}};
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
    { DB,headroom },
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
const start=performance.now(), cpu=process.cpuUsage();
const [sent,p95]=await wave(persons,(w,i)=>i>=count?sync(w):call(w,'prompt',{body:'question '+i,lang:'ja',tag:'travel',kind:'adaptive',context:[],bounty:0,priority:i%5===0?1:0,...(i%5===0?{goal:'speed',boostFee:5}:{}),n:3,days:1}));
const [feed,s95]=await wave(team,sync);
const offers=feed.map((v,i)=>[team[i],v.prompts?.find(p=>!p.mine&&!p.covered)]).filter(x=>x[1]);
const firstTimes=new Map();
const [replies,r95]=await wave(offers,async ([w,p])=>{
 const result=await call(w,'reply',{p:p.id,body:'simulated answer',ask:0});
 if(result.status===200&&!firstTimes.has(p.id))firstTimes.set(p.id,performance.now()-start);
 return result;
});
const firstMs=Math.round([...firstTimes.values()].reduce((a,b)=>a+b,0)/firstTimes.size);
const elapsed=Math.round(performance.now()-start),used=process.cpuUsage(cpu);
const {answers,first}=q('select count(*) answers,count(distinct p) first from responses').get();
const assignments=q("select count(*) n from assignments").get().n;
console.log(JSON.stringify({n,count,auto,firstMs,price:headroom.read().prices[1],cpu:Math.round((used.user+used.system)/1000),elapsed,assignments,first,answers,p95,s95,r95,errors:[...sent,...feed,...replies].filter(x=>x.status!==200).length}));
DB.raw.close();
}
for(let i=0;i<Number(process.env.RUNS||1);i++)
 for(const n of process.argv.slice(2).map(Number))
  for(const auto of (i%2?[true,false]:[false,true]))await run(n,n<80?.2:n<150?.25:.35,auto);
