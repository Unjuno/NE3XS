import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {database} from "./db.mjs";
import {changes} from "../nexus/row-delta.mjs";
const db=database(null,42).raw;
const sql=(s,...v)=>db.prepare(s).run(...v);
const get=(s,...v)=>db.prepare(s).get(...v);
const actor=id=>get("select stream_rev,sync_changes from users where id=?",id);
for(const u of ["owner","a","b","c"])sql("insert into users(id,age,created) values(?,1,unixepoch())",u);
sql("insert into prompts values('p','owner','test','[]','ja','general','adaptive',10,0,unixepoch(),unixepoch()+600,0)");
for(const u of ["a","b","c"])sql("insert into assignments values('p',?,?,unixepoch(),0)",u,u);
const snapshot=()=>JSON.stringify(db.prepare("select * from assignments order by u").all());
const before=snapshot();
for(const path of ["drizzle/0043_feed.sql","tests/rollback/0043.sql","drizzle/0043_feed.sql"]){
 db.exec("BEGIN;"+readFileSync(path,"utf8")+"COMMIT;");
 assert.equal(before,snapshot());
 assert.equal(get("pragma integrity_check").integrity_check,"ok");
 assert.deepEqual(db.prepare("pragma foreign_key_check").all(),[]);
}
const reply=u=>sql("insert into responses values(?, 'p',?,'reply',unixepoch(),null,0)",u,u);
const base=u=>({rev:actor(u).stream_rev,scope:u,until:99});
const c=base("c"),owner=base("owner"),b=base("b");
reply("a");
const a=actor("a");
reply("b");
assert.deepEqual(actor("a"),a);
assert.deepEqual([...changes(owner,actor("owner"),"owner",0,true).rs],["a","b"]);
assert.deepEqual([...changes(b,actor("b"),"b",0,true).rs],["b"]);
const hidden=changes(c,actor("c"),"c",0,true);
assert.deepEqual([...hidden.ps],["p"]);
assert.equal(hidden.rs.size,0);
assert.equal(hidden.threads.size,0);
sql("update assignments set skip=1 where p='p' and u='c'");
assert.ok(actor("c").stream_rev>c.rev+2);
db.close();
console.log("PASS migration, rollback, reapply, coverage, owner and author deltas");

// A stale empty connection still updates presence and observes rising pressure.
// The short-lived alias optimization must never confer session authority.
const {api}=await import("../nexus/api.mjs");
const {randomUUID,createHash}=await import("node:crypto");
const DB=database(),stream={},token=randomUUID(),actorId=randomUUID();
const exec=(s,...v)=>DB.raw.prepare(s).run(...v);
exec("insert into users(id,age,created,mode,seen) values(?,1,unixepoch()-100000,'answer',unixepoch()-70)",actorId);
exec("insert into sessions values(?,?,unixepoch()+600)",createHash("sha256").update(token).digest("hex"),actorId);
exec("insert or replace into config values('gc',unixepoch()+600)");
const levels=[];
async function sync(){
 const r=await api(new Request("https://example.org/api/sync/events?cursor=0",{
  headers:{cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1",Origin:"https://example.org"}
 }),{DB,stream,onSample:n=>levels.push(n)});
 return {status:r.status,...await r.json()};
}
assert.deepEqual((await sync()).prompts,[]);
assert.equal(DB.raw.prepare("select seen>=unixepoch()-2 ok from users where id=?").get(actorId).ok,1);
exec("update users set seen=unixepoch()-60 where id=?",actorId);
stream.until=0;
assert.equal((await sync()).unchanged,true);
assert.equal(DB.raw.prepare("select seen>=unixepoch()-2 ok from users where id=?").get(actorId).ok,1);
exec("insert or replace into request_meter values(strftime('%Y-%m','now'),500000)");
assert.equal((await sync()).pressure,3);
assert.deepEqual(levels,[0,0,3]);
exec("delete from sessions");
assert.equal((await sync()).status,401);
DB.raw.close();
console.log("PASS cold and resumed presence, meter, revocation");
