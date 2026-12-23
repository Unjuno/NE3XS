// Independent 6-minute observation windows per traffic tier, with 2 min warm-up and follow-up.
// Users synchronize in waves. Potential speed buyers retain their former budget;
// those who cannot afford an increase submit unboosted. No change in arrivals.
import {policy,fixed} from "../nexus/headroom.mjs";
import {DatabaseSync} from "node:sqlite";
import {firstDraw,moreDraw,allocation,unifiedRaceSQL,extraRaceSQL,answerGoal} from "../nexus/api.mjs";
import assert from "node:assert/strict";
function rng(seed){
  return ()=>seed=(Math.imul(1664525,seed)+1013904223)>>>0;
}
function run(seed,n,base,slots,auto){
  const cap=auto?policy(n/128):fixed,rate=.5;
  const choice=true, goals=rng(seed*1783);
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
  for(now=0;now<600;now+=10){
    const arrivals=Math.round(base*[1.5,1,.5][now/10%3]);
    for(let j=0;j<arrivals;j++){
      const x=mix()/2**32;
      let priority=x<.1?2:x<.3?1:0;
      const goal=goals()<2**31?"speed":"more";
      if(goal==="speed" && cap.prices[priority]>fixed.prices[priority])priority=0;
      const row=add.run(now,priority,Number(mix()/2**32<rate));
      if(priority)setGoal.run(row.lastInsertRowid,goal);
    }
    earn.run(now-10);
    const jobs=first.all(now-120,slots);
    const quota=allocation(slots,jobs.length);
    if(quota.extra && cap.goal>1)
      jobs.push(...extra.all(Math.min(cap.goal,answerGoal(slots,jobs.length)),now-120,quota.extra));
    assert(jobs.length<=slots);
    for(const {id} of jobs){
      reply.run(now+10,id);record.run(id,++actor);clear.run(id);
    }
  }
  const stats=q("select count(*) questions,sum(n) answers,avg(coalesce(first,120)) wait, sum(first is null) missing from prompts where created>=120 and created<480").get();
  db.close();
  return {seed,n,base,slots,auto,...stats};
}
for(let seed=1;seed<=5;seed++)
 for(const load of [[32,2,4],[72,4,7],[112,6,9],[160,8,11],[240,12,15],[320,16,18]])
  for(const auto of [false,true])console.log(JSON.stringify(run(seed,...load,auto)));
