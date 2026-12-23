// Execute the shipped foreground loop against a virtual monotonic clock.
// All timers start at the same instant. No data, notifications or input.
import {runInNewContext} from "node:vm";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const [, ,version, n="1000", duration="60",transport="notice"]=process.argv;
const src=readFileSync((version==="base"?"../bench93/":"")+"nexus/ui.js","utf8");
const start=1e6, end=start+Number(duration)*1000;
const code=src.slice(src.indexOf("async function loop() {"),src.indexOf("setTimeout(loop, 1500);"));
const plan=[];
for(const mode of ["ask","answer"]){
 let now,task,marks;
 const ctx={networkEpoch:0,sideRoot:"",shortId:null,active:null,mode,
 data:{pressure:0,prompts:[],replies:[]},navigator:{onLine:true},document:{hidden:false},
 busy:false,syncing:false,recovering:false,offline:false,transfer:false,
 catchupAt:0,normalCadenceAt:0,retryReadAt:0,recordLimit(){},bridgeOpening:()=>false,
 Date:{now:()=>now},performance:{now:()=>now},serverSeconds:()=>Math.floor(now/1000),
 setTimeout(fn,d){assert(!task && d>0);task=[fn,d]},
 async sync(){marks.push(now-start);ctx.streamSocket.checked=now}};
 runInNewContext(code,ctx);
 for(let i=Number(mode==="answer");i<Number(n);i+=2){
  now=start;ctx.quietSince=0;
  ctx.streamSocket={readyState:1,checked:start};
  if(transport==="notice"){
   ctx.streamSocket.queueNotice=start;
   const init=src.match(/s\.idleLease \|\|= (\d+)\+Math.floor\(Math.random\(\)\*(\d+)\)/);
   if(init)ctx.streamSocket.idleLease=+init[1]+Math.floor(+init[2]*((i*0.61803398875)%1));
  }
  task=[ctx.loop,1500];marks=[];
  while(task && now+task[1]<=end){
   const [fn,d]=task;task=null;now+=d;await fn();
  }
  plan[i]=marks;
 }
}
console.log(JSON.stringify(plan));
