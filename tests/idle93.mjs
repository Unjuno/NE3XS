import {database} from "./db.mjs";
import {api} from "../nexus/api.mjs";
import {notices} from "../nexus/notice.mjs";
import {createHash,randomUUID} from "node:crypto";
import assert from "node:assert/strict";

const DB=database(),stream={},actor=randomUUID(),token=randomUUID();
const sql=(text,...args)=>DB.raw.prepare(text).run(...args);
sql("insert into users(id,created,age,mode,seen) values(?,unixepoch()-86401,1,'answer',unixepoch())", actor);
sql("insert into sessions values(?,?,unixepoch()+600)",createHash("sha256").update(token).digest("hex"),actor);
sql("insert or replace into config values('gc',unixepoch()+600)");
const origin="https://example.org";
async function sync(){
 const response=await api(new Request(origin+"/api/sync/events?cursor=0",{
  headers:{Origin:origin,cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1"}
 }),{DB,stream});
 return {status:response.status,...await response.json()};
}
const first=await sync();
assert.equal(first.status,200);
assert.deepEqual(first.prompts,[]);
assert.equal(first.balance,0);
assert.equal(stream.emptyInbox,"[]");
sql("update users set seen=unixepoch()-6 where id=?",actor);
stream.until=0;
assert.equal((await sync()).unchanged,true);
assert.ok(stream.lastPulse);
sql("insert into movements values(?,'mint',?,3000000,'grant',null,null,unixepoch(),null)",randomUUID(),actor);
const changed=await sync();
assert.equal(changed.balance,3000000);
assert.equal(changed.fee,3);
sql("delete from sessions where u=?",actor);
assert.equal((await sync()).status,401);
DB.raw.close();

// A dropped or failed private subscription must not leave the UI in quiet mode.
for(const fail of [false,true]){
 let task,received=0,lost=0;
 const ws=Object.assign(new EventTarget(),{accept(){},close(){}});
 const channel=notices({idFromName:x=>x,get:()=>({fetch:async()=>{
  if(fail)throw new Error("test");
  return {webSocket:ws};
 }})},{waitUntil(p){task=p}});
 const stop=channel.subscribe("user",()=>received++,()=>lost++);
 await task;
 if(!fail)ws.dispatchEvent(new Event("message"));
 ws.dispatchEvent(new Event("close"));
 ws.dispatchEvent(new Event("error"));
 ws.dispatchEvent(new Event("message"));
 assert.equal(received,fail?0:2);
 assert.equal(lost,1);
 stop();
}
console.log("PASS empty pulse, wallet invalidation, revocation, subscription fallback");
