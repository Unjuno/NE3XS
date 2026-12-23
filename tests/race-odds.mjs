// Isolate the exact ranking SQL for two equally eligible candidates.
import { waitRaceSQL, unifiedRaceSQL, extraRaceSQL, quote } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
const db=database().raw;
const now=Math.floor(Date.now()/1000);
db.function("unixepoch",()=>now);
for(const id of ["a","b"]){
  db.prepare("insert into users(id,created,age,mode,seen) values(?,?,1,'ask',?)").run(id,now-500,now);
  db.prepare("insert into prompts values(?,?,?,'[]','ja','books','adaptive',10,0,?,?,0)").run(id,id,"Question",now,now+600);
}
let pick=db.prepare("select id from prompts order by "+waitRaceSQL+" limit 1");
function test(label,expected){
  let wins=0;
  for(let i=0;i<20000;i++)wins+=Number(pick.get().id==="a");
  console.log(label,wins,20000);
  assert(Math.abs(wins/20000-expected)<0.02);
}
test("same",0.5);
db.prepare("insert into wait_credit values('a',?)").run(now);
test("helper",0.6);
db.exec("delete from wait_credit; update prompts set created=created-60 where id='a'");
test("older by 60s",2/3);
db.prepare("update prompts set created=?,priority=case id when 'a' then 2 else 1 end").run(now);
test("5 vs 2 EMP",2/3);
const fee=priority=>quote({priority,days:1,kind:"adaptive",bounty:0,context:[]});
assert.deepEqual([fee(1)-fee(0),fee(2)-fee(0)],[2,5]);
db.prepare("update prompts set created=? where id='a'").run(now-180);
db.prepare("insert into assignments values('b','a','A001',?,0)").run(now-5);
db.prepare("insert into responses values('r','b','a','done',?,null,0)").run(now);
assert.equal(db.prepare("select earned from wait_credit where p='a'").get().earned,now);
db.exec("delete from wait_credit; update prompts set created=unixepoch(),priority=case id when 'a' then 2 else 1 end");
pick=db.prepare("select id from prompts order by "+unifiedRaceSQL+" limit 1");
test("unified 5 vs 2 EMP",3/5);
db.exec("update prompts set priority=0");
pick=db.prepare("select id from prompts order by "+extraRaceSQL+" limit 1");
test("zero vs one existing responder",1/1.7);
db.close();
