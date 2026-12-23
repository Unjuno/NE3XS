// Discrete event simulation using the router's actual SQLite draw expressions.
// Uniform language, fit, and eligibility. One distinct respondent per slot.
// Measure arrivals in [600,960); keep arrivals going through the last follow-up.
import {DatabaseSync} from "node:sqlite";
import {firstDraw,moreDraw,allocation,unifiedRaceSQL,extraRaceSQL,answerGoal} from "../nexus/api.mjs";
import assert from "node:assert/strict";
function rng(seed){
  return ()=>seed=(Math.imul(1664525,seed)+1013904223)>>>0;
}
function run(seed,slots,rate,policy){
  const split=true,choice=true, goals=rng(seed*1783);
  const db=new DatabaseSync(":memory:"), random=rng(seed+500), mix=rng(seed*7919);
  let now=0;
  db.function("unixepoch",()=>now);
  db.function("random",()=>random());
  db.exec(`create table prompts(id integer primary key,created,priority,helper,n default 0,first);
    create table boost_goal(p integer primary key,goal);create table responses(p,u,primary key(p,u));
    create table wait_credit(p integer primary key);`);
  const q=s=>db.prepare(s);
  const add=q("insert into prompts(created,priority,helper) values(?,?,?)");
  const setGoal=q("insert into boost_goal values(?,?)");
  const earn=q("insert into wait_credit select id from prompts where helper and created=? and n=0");
  const first=q(`select id from prompts where n=0 and created>? order by
    ${choice?firstDraw:unifiedRaceSQL} limit ?`);
  const extra=q(`select id from prompts where n>0 and n<? and created>? order by
    ${choice?moreDraw:extraRaceSQL} limit ?`);
  const reply=q("update prompts set first=coalesce(first,?-created),n=n+1 where id=?");
  const record=q("insert into responses values(?,?)");
  const clear=q("delete from wait_credit where p=?");
  let actor=0;
  for(now=0;now<1080;now+=10){
    const arrivals=([12,8,2,2])[now/10%4];
    for(let j=0;j<arrivals;j++){
      const x=mix()/2**32;
      const goal=x<.3?(goals()<2**31?"speed":"more"):null;
      const level=goal==="more" && policy==="metered"?2:x<.1?2:x<.3?1:0;
      const row=add.run(now,level,Number(mix()/2**32<rate));
      if(goal)setGoal.run(row.lastInsertRowid,goal);
    }
    // Participation follows an external completed answer after ten seconds.
    earn.run(now-10);
    const jobs=first.all(now-120,slots);
    const quota=allocation(slots,jobs.length);
    if(quota.extra && (split || !jobs.length))
      jobs.push(...extra.all(answerGoal(slots,jobs.length),now-120,quota.extra));
    assert(jobs.length<=slots);
    for(const {id} of jobs){
      reply.run(now+10,id);record.run(id,++actor);clear.run(id);
    }
  }
  const rows=q("select prompts.*,goal from prompts left join boost_goal on p=id where created>=600 and created<960").all();
  assert.equal(rows.length,216);
  for(const r of rows)assert((r.first===null)===(r.n===0));
  const groups=[rows,rows.filter(r=>!r.helper),rows.filter(r=>r.helper),
    ...[0,1,2].map(i=>rows.filter(r=>r.priority===i)),...["speed","more"].map(g=>rows.filter(r=>r.goal===g))];
  const stats=groups.map(g=>g.reduce((s,r)=>[s[0]+1,s[1]+(r.first??120),s[2]+(r.first===null),s[3]+r.n,s[4]+(r.first!==null&&r.first<=30),
    s[5]+(r.goal!=="more"?0:policy==="metered"?Math.min(5,Math.max(0,r.n-1)):[0,2,5][r.priority])],[0,0,0,0,0,0]));
  db.close();
  return {seed,slots,rate,policy,stats};
}
for(const seed of Array.from({length:20},(_,i)=>i+1))
 for(const slots of [4,7,10])for(const rate of [.25,.5,.75])
  for(const policy of ["prepaid","metered"])console.log(JSON.stringify(run(seed,slots,rate,policy)));
