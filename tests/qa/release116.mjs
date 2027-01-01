import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash,randomUUID} from "node:crypto";
import {runInNewContext} from "node:vm";
import {database} from "../db.mjs";
import {checkpoint,migrateSQLite} from "./schema.mjs";
import {budget} from "../../nexus/economy.mjs";
import worker from "../../dist/server/index.js";

const db=()=>migrateSQLite(database(null,checkpoint));
const origin="https://ne3xs.com";
const signup={kind:"signup",age:true};
async function send(DB,path,body,token="",host=origin){
  return worker.fetch(new Request(host+"/api/"+path,{method:"POST",
    headers:{Origin:host,"Content-Type":"application/json","X-NE3XS-Client":"1",
      cookie:"__Host-ne3xs="+token,"Idempotency-Key":randomUUID()},
    body:JSON.stringify(body)}),{DB});
}
test("WebAuthn uses canonical HTTPS origin and rejects unrelated hosts",async()=>{
  const DB=db();
  for(const host of ["https://example.org","http://ne3xs.com","https://ne3xs.com:8443"])
    assert.equal((await send(DB,"options",signup,"",host)).status,403);
  const r=await send(DB,"options",signup);
  assert.equal((await r.json()).options.rp.id,"ne3xs.com");
});
test("both key operations require existing authentication and bind the session",async()=>{
  const DB=db(), q=s=>DB.raw.prepare(s), owner=randomUUID(), key=randomUUID();
  q("insert into users(id,created,age) values(?,unixepoch(),1)").run(owner);
  q("insert into keys values(?,?,?,0)").run(key,owner,"[]");
  const a=randomUUID(),b=randomUUID();
  for(const token of [a,b])q("insert into sessions values(?,?,unixepoch()+600)").run(
    createHash("sha256").update(token).digest("hex"),owner);
  for(const kind of ["add","remove"]){
    const request={kind,age:false,...(kind==="remove"?{key}:{})};
    assert.equal((await send(DB,"options",request)).status,401);
    const {options,challenge}=await (await send(DB,"options",request,a)).json();
    assert.equal(options.userVerification,"required");
    assert.equal(options.allowCredentials[0].id,key);
    assert.ok(!options.user);
    // Same valid session and a fresh challenge, without a signed assertion.
    const direct=await (await send(DB,"options",request,a)).json();
    assert.equal((await send(DB,"finish",{challenge:direct.challenge,credential:{id:key}},a)).status,403);
    assert.equal(q("select count(*) n from keys").get().n,1);
    assert.equal(q("select count(*) n from sessions").get().n,2);
    const finish={challenge,credential:{id:key}};
    assert.equal((await send(DB,"finish",finish,b)).status,403);
    assert.equal((await send(DB,"finish",finish,a)).status,403);
  }
  assert.ok((await send(DB,"remove",{key},a)).status>=400);
  assert.equal(q("select count(*) n from keys").get().n,1);
});
test("legacy snapshot route remains closed even with old environment bindings",async()=>{
  for(const method of ["GET","POST","HEAD"]){
    const r=await worker.fetch(new Request(origin+"/api/maintenance/v64",{method,headers:{Authorization:"Bearer fixture"}}),
      {SNAPSHOT_AUTH:"fixture"});
    assert.equal(r.status,404);assert.equal(await r.text(),"");
  }
});
test("policy boundaries are estimates, stop at the existing monthly threshold",()=>{
  const end=new Date("2027-01-31T12:00Z");
  assert.equal(budget(0,0,end),0);
  assert.equal(budget(424999,0,end),2);
  assert.equal(budget(425001,0,end),3);
  assert.equal(budget(0,2**29,end),3);
  assert.equal(budget(60000,0,new Date("2027-01-01T00:00Z")),2);
  assert.equal(budget(60000,0,end),0);
});
test("view receipt retries reuse the key, stop after three and signal the owner",async()=>{
  const js=readFileSync("nexus/ui.js","utf8"), calls=[], notes=[];
  const ctx={crypto,scope:"account",data:{},receipts:new Set(["account:r"]),t:x=>x,
    api:async(path,body,key)=>{calls.push(key);throw Error("offline")},
    notice:x=>notes.push(x),setTimeout:f=>f()};
  await runInNewContext(js.slice(js.indexOf("async function settleViews"),js.indexOf("function observeVisibleAnswer"))+
    '\nsettleViews("account",["r"])',ctx);
  assert.equal(calls.length,3);assert.equal(new Set(calls).size,1);
  assert.equal(notes.length,1);assert.equal(ctx.receipts.size,0);
});
