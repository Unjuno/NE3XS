import assert from "node:assert/strict";
import {database} from "./db.mjs";
const db=database().raw;
const now=Math.floor(Date.now()/1000);
db.function("unixepoch",()=>now);
for(let i=0;i<10;i++){
  db.prepare("insert into users(id,created,age,mode,seen) values(?,?,1,'ask',?)").run(String(i),now-500,now);
  db.prepare("insert into prompts values(?,?,?,'[]','ja','books','adaptive',10,0,?,?,0)").run(String(i),String(i),"Question",now-10,now+600);
}
function signal(){
  return db.prepare("select seconds from wait_pressure where lang='ja'").get().seconds;
}
assert.equal(signal(),0);
db.prepare("insert into assignments values('9','0','A001',?,0)").run(now);
db.prepare("insert into responses values('r','9','0','done',?,null,0)").run(now);
assert.equal(db.prepare("select earned from wait_credit where p='0'").get().earned,now);
for(const [age,seconds] of [[10,20],[27,10],[30,0],[90,0],[12,20]]){
  db.prepare("update prompts set created=? where id='1'").run(now-age);
  assert.equal(signal(),seconds);
}
db.prepare("update prompts set created=?,lang='en' where id='1'").run(now-80);
assert.equal(signal(),20);
db.prepare("update responses set at=? where id='r'").run(now-15);
assert.equal(signal(),0);
db.close();
console.log("PASS fresh credit, no samples, stale supply, language separation, age brake and recovery");
