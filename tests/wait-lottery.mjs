// Synthetic matched cohorts. No network or real-time sleeping.
import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID as id } from "node:crypto";
const realNow = Date.now;
async function run(seed,waitCreditSeconds,width,n) {
  let clock=Math.floor(realNow()/1000),state=seed;
  Date.now=()=>clock*1000;
  const DB = database(),
    q = (s) => DB.raw.prepare(s),
    now = Math.floor(Date.now() / 1000);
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
          "X-NE3XS-Offer": "1",
          "content-type": "application/json",
          Origin: origin,
          "Idempotency-Key": key,
        },
        method: body ? "POST" : "GET",
        body: JSON.stringify(body),
      }),
      { DB, waitCreditSeconds },
    );
    let v = await r.json();
    if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
    return { ...v, status: r.status };
  }
  function account(mode, i) {
    const u = id(),
      token = id(),
      lang = "ja";
    q(
      "insert into users(id,created,age,mode,seen,lang,tags,cap) values(?,?,1,?,?,?,?,5)",
    ).run(u, now, mode, mode === "answer" ? now : 0, lang, "books");
    q("insert into sessions values(?,?,?)").run(
      createHash("sha256").update(token).digest("hex"),
      u,
      now + 600,
    );
    q(
      "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
    ).run(id(), u, now);
    return { u, token, lang };
  }

  DB.raw.function("unixepoch",()=>clock);
  DB.raw.function("random",()=>state=(Math.imul(1664525,state)+1013904223)>>>0);
  q("insert into secrets values('alias',?)").run(id());
  q("insert into market values(1,?,0,1)").run(now);
  function root(a,lang){
    const p=id();
    q("insert into prompts values(?,?,?,'[]',?,'books','adaptive',10,0,?,?,0)")
      .run(p,a.u,"A question?",lang,clock,clock+3600);
    return {...a,p};
  }
  const cohort=Array.from({length:24},()=>root(account("ask"),"ja"));
  // Every sixth question carries the UI boost, balanced across both cohorts.
  const paid=cohort.filter((w,i)=>i%6===0);
  for(const w of paid)q("update prompts set priority=1 where id=?").run(w.p);
  const helpers=cohort.slice(0,n);
  const external=helpers.map(()=>root(account("ask"),"en"));
  q("update users set seen=unixepoch()").run();
  for(const [i,w] of helpers.entries())
    q("insert into assignments values(?,?,?,unixepoch(),0)").run(external[i].p,w.u,"A001");
  async function reply(w,p){
    const r=await call(w,"reply",{p,body:"A completed response",ask:0});
    assert.equal(r.status,200);
  }
  clock+=10;
  await Promise.all(helpers.map((w,i)=>reply(w,external[i].p)));
  assert.equal(q("select count(*) n from wait_credit").get().n,n);
  // Previous batch in the same language supplies a measured warm start.
  for(let i=0;i<width;i++){
    const prev=root(account("ask"),"ja"), actor=account("ask");
    q("insert into assignments values(?,?,?,unixepoch(),0)").run(prev.p,actor.u,"A001");
    q("insert into responses values(?,?,?,'prior',unixepoch(),null,0)").run(id(),prev.p,actor.u);
  }
  const first=new Map(), jobs=[], trace=[];
  for(let round=0;round<4;round++){
    if(first.size===24)break;
    trace.push(q("select * from wait_pressure where lang='ja'").get());
    const viewers=Array.from({length:width},()=>root(account("ask"),"fr"));
    q("update users set seen=unixepoch()").run();
    const wave=await Promise.all(viewers.map(async w=>{
      const feed=await call(w,"sync/events?wait="+w.p);
      assert.equal(feed.status,200);
      const p=feed.prompts.find(p=>!p.mine&&!p.closed&&!p.covered);
      if(!p)return null;
      assert(cohort.some(c=>c.p===p.id));
      return [w,p.id];
    }));
    clock+=15;
    await Promise.all(wave.filter(Boolean).map(([w,p])=>reply(w,p)));
    for(const [,p] of wave.filter(Boolean)){
      jobs.push(p);
      if(!first.has(p))first.set(p,clock-now);
    }
    assert.equal(q("select count(*) n from wait_credit c join responses r on c.p=r.p").get().n,0);
  }
  function group(list){
    const waits=list.map(w=>first.get(w.p)??null);
    const replies=jobs.filter(p=>list.some(w=>w.p===p)).length;
    return {waits,replies};
  }
  console.log(JSON.stringify({seed,width,n,paid:group(paid),free:group(cohort.filter(w=>!paid.includes(w))),waitCreditSeconds,helpers:group(helpers),others:group(cohort.slice(n))}));
  DB.raw.close();
}
try{
 for(let seed=1;seed<=Number(process.argv[2]||1);seed++)
  for(const width of [3,8,12])for(const n of [6,12,18])
   for(const seconds of [15,"auto","weighted"])await run(seed,seconds,width,n);
}finally{Date.now=realNow}
