// Exercise the built worker with two isolated hosts and a request-scoped fallback.
import worker from "../dist/server/index.js";
import {database} from "./db.mjs";
import {createHash,randomUUID} from "node:crypto";
import assert from "node:assert/strict";
const Base=Response,Pair=globalThis.WebSocketPair;
const origin="https://example.org";
globalThis.Response=class extends Base{
  constructor(body,opts){if(opts?.status===101)return opts;super(body,opts)}
};
globalThis.WebSocketPair=class {
  constructor(){
    this.client={frames:[]};
    this.server={accept(){},close(){},send:s=>this.client.frames.push(JSON.parse(s)),
      addEventListener:(name,fn)=>{this.client[name]=fn}};
  }
};
const token=randomUUID(),id=randomUUID(),sid=createHash("sha256").update(token).digest("hex");
async function connect(tag,pooled){
 const DB=database();
 const run=(s,...args)=>DB.raw.prepare(s).run(...args);
 run("insert into users(id,age,created,mode,seen,tags) values(?,1,unixepoch()-80000,'ask',unixepoch(),?)",id,tag);
 run("insert into sessions values(?,?,unixepoch()+100)",sid,id);
 const env={DB,...(pooled?{NE3XS_SYNC_OWNER:{DB}}:{})};
 const r=await worker.fetch(new Request(origin+"/api/live?q=1",{headers:{
  Cookie:"__Host-ne3xs="+token,Origin:origin,Upgrade:"websocket"
 }}),env);
 assert.equal(r.status,101);
 return {DB,ws:r.webSocket,tag};
}
try{
 const actors=await Promise.all([connect("a",true),connect("b",true),connect("c",false)]);
 for(const [k,revision] of [[1,0],[2,1],[3,1]]){
  await Promise.all(actors.map(async({ws,tag,DB})=>{
   if(k===3)DB.raw.exec("delete from sessions");
   await ws.message({data:JSON.stringify([k,0,revision])});
   const [seq,status,body]=ws.frames.at(-1);
   assert.equal(seq,k);assert.equal(status,k===3?401:200);
   if(k===1)assert.equal(body.full.tags,tag);
   if(k===2)assert.equal(typeof body,"number");
   if(k===3)DB.raw.close();
  }));
 }
 console.log("Built worker: independent stores, fallback, checkpoint, revocation verified");
}finally{globalThis.Response=Base;globalThis.WebSocketPair=Pair}
