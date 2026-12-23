import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {syncPool} from "../nexus/sync-pool.mjs";
import {api} from "../nexus/api.mjs";
import {database} from "./db.mjs";

const DB=database(), pool=syncPool(DB,8,2);
const run=(s,...a)=>DB.raw.prepare(s).run(...a);
const one=(s,...a)=>DB.raw.prepare(s).get(...a);
const origin="https://example.org";
function actor(index){
  const id=randomUUID(),token=randomUUID();
  const sid=createHash("sha256").update(token).digest("hex");
  run("insert into users(id,age,created,mode,seen,tags) values(?,1,unixepoch()-100000,'ask',unixepoch()-70,?)",id,"tag"+index);
  run("insert into sessions values(?,?,unixepoch()+600)",sid,id);
  return {id,sid,token,stream:{},index};
}
async function sync(a,owner=a.id){
  const r=await api(new Request(origin+"/api/sync/events?cursor=0",{
    headers:{cookie:"__Host-ne3xs="+a.token,"X-NE3XS-Client":"1",Origin:origin}
  }),{DB,stream:a.stream,syncPool:pool,socketActor:owner});
  return {status:r.status,...await r.json()};
}
const actors=Array.from({length:64},(_,i)=>actor(i));
const [revoked,expired,disabled,limit,stale,other]=actors;
run("insert or replace into config values('gc',unixepoch()+600)");
run("delete from sessions where id=?",revoked.sid);
run("update sessions set expires=unixepoch()-1 where id=?",expired.sid);
run("update users set active=0 where id=?",disabled.id);
const now=Date.now;
const fixed=now();
Date.now=()=>fixed;
try{
  const key=limit.id+":r"+Math.floor(fixed/60000);
  run("insert into limits values(?,89,unixepoch()+120)",key);
  const rows=await Promise.all(actors.map(a=>sync(a)));
  for(const [i,r] of rows.entries()){
    if(i<3){assert.equal(r.status,401);assert.ok(!r.local);continue}
    assert.equal(r.status,200);
    assert.equal(r.tags,"tag"+i);
    assert.equal(r.balance,0);
    assert.equal(one("select seen>=unixepoch()-3 ok from users where id=?",actors[i].id).ok,1);
  }
  assert.equal(new Set(rows.slice(3).map(r=>r.local)).size,61);
  assert.equal((await sync(limit)).status,429);
  assert.equal(one("select n from limits where k=?",key).n,90);
  const mismatch=await sync(stale,other.id);
  assert.equal(mismatch.status,401);
  assert.ok(!mismatch.local);
  run("update limits set n=89 where k=?",key);
  const pair=await Promise.all([sync(limit),sync({...limit,stream:{}})]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,429]);
  run("insert into movements values(?,'mint',?,3000000,'grant',null,null,unixepoch(),null)",randomUUID(),other.id);
  const changed=await Promise.all([sync(other),sync(stale)]);
  assert.equal(changed[0].balance,3000000);
  assert.notEqual(changed[1].balance,3000000);
  run("delete from sessions where id=?",other.sid);
  assert.equal((await sync(other)).status,401);
}finally{Date.now=now;DB.raw.close()}
console.log("64 actors: isolated results, invalidation, quota race and wallet refresh verified");
