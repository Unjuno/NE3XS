// Isolate the two 5 s gates independently, holding other conditions fixed.
// Synthetic timestamps, SQLite statement counts, not a latency benchmark.
import {database} from "./db.mjs";
import {createHash,randomUUID} from "node:crypto";
import assert from "node:assert/strict";
const origin="https://example.org";
const real=Date.now;
try{
 for(const [version,path] of [[91,"../../bench92"],[92,"../../bench93"],[93,".."]]){
  const {api}=await import(path+"/nexus/api.mjs");
  const DB=database(null,version===93?42:41);
  const now=Math.floor(real()/1000);
  Date.now=()=>now*1000;
  const q=(s,...a)=>DB.raw.prepare(s).run(...a);
  q("insert or replace into config values('gc',?)",now+900);
  const prepare=DB.prepare.bind(DB);
  const tally={};
  DB.prepare=s=>{
   const stmt=prepare(s);
   for(const kind of ["run","all","first"]){
    const call=stmt[kind];
    stmt[kind]=(...args)=>{
     const label=s.includes("insert into limits select")?"auth":s.includes(" eligible")?"pulse":"other";
     tally[label]=(tally[label]||0)+1;
     return call(...args);
    };
   }
   return stmt;
  };
  const users=[];
  for(let i=0;i<100;i++){
   const id=randomUUID(),token=randomUUID();
   q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)",id,now-172800,i%2?"answer":"ask",now);
   q("insert into sessions values(?,?,?)",createHash("sha256").update(token).digest("hex"),id,now+600);
   const headers={Origin:origin,cookie:"__Host-ne3xs="+token,"X-NE3XS-Client":"1"};
   async function read(stream){
    const res=await api(new Request(origin+"/api/sync/events?cursor=0",{headers}),{DB,stream});
    assert.equal(res.status,200);
    const state=await res.json();
    assert(state.unchanged || state.balance===0 && state.prompts.length===0);
   }
   const stream={};await read(stream);users.push({stream,read});
  }
  for(const heartbeat of [false,true])for(const expired of [false,true]){
   q("update users set seen=?",now-(heartbeat?6:1));
   tally.auth=tally.pulse=tally.other=0;
   for(const {stream,read} of users)await read({...structuredClone(stream),until:now+(expired?-1:4)});
   assert.equal(tally.auth,100);
   console.log(JSON.stringify({version,heartbeat,expired,...tally,sql:tally.auth+tally.pulse+tally.other}));
  }
  DB.raw.close();
 }
}finally{Date.now=real}
