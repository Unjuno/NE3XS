// Run with SECOND=1 node tests/wait-market.mjs 100 100 100. Each wave uses fresh in-memory data.
import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
async function run(n,ratio,rate){
  const DB = database(),
    q = (s) => DB.raw.prepare(s),
    now = Math.floor(Date.now() / 1000);
  const persons = [];
  const count=Math.round(n*ratio);
  for (let i = 0; i < n; i++) {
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
          "X-NE3XS-Offer":"1",cookie: "__Host-ne3xs=" + who.token,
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
  const [sent,p95]=await wave(ask,(w,i)=>call(w,'prompt',{body:'question '+i,lang:'ja',tag:'travel',kind:'adaptive',context:[],bounty:0,priority:0,n:3,days:1}));
  assert(sent.every(v=>v.status===200));
  const roots=ask.map(w=>q("select id from prompts where u=?").get(w.u)?.id);
  const [feeds,s95]=await wave(persons,(w,i)=>i<count && i<Math.round(count*rate) && roots[i]
   ? call(w,'sync/events?wait='+roots[i]):sync(w));
  const jobs=feeds.map((v,i)=>[persons[i],v.prompts?.find(p=>!p.mine&&!p.closed&&!p.covered)]).filter(x=>x[1]);
  for(const [w,p] of jobs) assert.notEqual(q("select u from prompts where id=?").get(p.id).u,w.u);
  const [answers,r95]=await wave(jobs,([w,p])=>call(w,"reply",{p:p.id,body:"A sample response",ask:0}));
  const stats=q('select count(*) replies,count(distinct p) firsts from responses').get();
  assert.equal(stats.replies,answers.filter(v=>v.status===200).length);
  const errors=[...sent,...feeds,...answers].filter(v=>v.status!==200).map(v=>v.status);
  console.log(JSON.stringify({n,count,rate,p95,s95,r95,jobs:jobs.length,...stats,errors:errors.length,code:errors[0]}));
  if(process.env.SECOND){
    // Two nominal 30s rounds. No wall-clock advance or timer-triggered releases.
    const next=await Promise.all(team.map(sync));
    const extra=next.map((v,i)=>[team[i],v.prompts.find(p=>!p.mine&&!p.closed&&!p.covered)])
      .filter(x=>x[1]);
    const sent2=await Promise.all(extra.map(([w,p])=>call(w,"reply",{p:p.id,body:"Round two",ask:0})));
    assert([...next,...sent2].every(v=>v.status===200));
    const after=q('select count(*) replies,count(distinct p) firsts from responses').get();
    console.log(JSON.stringify({rate,n,round:2,...after}));
  }
  assert.equal(errors.length,0);
  DB.raw.close();
}
for(const n of process.argv.slice(2).map(Number))
 for(const rate of (process.env.RATES || "0,0.25,0.5,0.75,1").split(",").map(Number)) await run(n,.8,rate);
