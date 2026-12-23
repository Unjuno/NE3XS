import {workerData} from "node:worker_threads";
import {api} from "../nexus/api.mjs";
import {database} from "./db.mjs";
import assert from "node:assert/strict";
if(workerData){
 const {file,w,p,gate}=workerData;
 const DB=database(file);
 Atomics.add(gate,0,1);
 Atomics.notify(gate,0);
 for(let n;(n=Atomics.load(gate,0))<8;)assert.notEqual(Atomics.wait(gate,0,n,20000),"timed-out");
 const response=await api(new Request("https://example.org/api/reply",{
  headers:{cookie:"__Host-ne3xs="+w.token,"X-NE3XS-Client":"1","content-type":"application/json",
   Origin:"https://example.org","Idempotency-Key":crypto.randomUUID()},
  method:"POST",body:JSON.stringify({p,body:"A distinct answer",ask:0})
 }),{DB});
 assert.equal(response.status,200,await response.text());
 DB.raw.close();
}
