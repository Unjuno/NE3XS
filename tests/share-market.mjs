// Replay matched metered cohorts. Fixed rating mix and factor; no grants during observation.
// All trial populations are independent. Opening supply 10 EMP per question.
// Base fee 0. Speed boosts retain the recorded 2/5 EMP prices.
import {readFileSync} from "node:fs";
import {reward,tokens} from "../nexus/api.mjs";
import assert from "node:assert/strict";
const rows=readFileSync("tests/results/metered-stream.jsonl","utf8").trim().split("\n").map(JSON.parse);
const M=1e6,award=reward(tokens("Synthetic substantial text for a reply"),5,1);
for(const slots of [4,7,10]){
 const sample=rows.filter(x=>x.policy==="metered"&&x.slots===slots);
 assert.equal(sample.length,60);
 const sum=(g,k)=>sample.reduce((n,x)=>n+x.stats[g][k],0);
 const opening=sum(0,0)*10*M,paid=sum(7,5),other=sum(0,3)-paid;
 const speed=(2*sum(4,0)+5*(sum(5,0)-sum(7,0)))*M;
 for(const pct of [0,10])for(const share of [0,500000,800000,900000]){
   const transfer=paid*share,burn=paid*(M-share)+speed;
   const mint=(Math.round(other*pct/100)+(share?0:Math.round(paid*pct/100)))*award;
   const ending=opening+mint-burn;
   assert.equal(ending,opening+mint-speed-paid*M+transfer);
   console.log(JSON.stringify({slots,pct,share:share/M,paid,speed:speed/M,transfer:transfer/M,mint:mint/M,burn:burn/M,ending:ending/M}));
 }
}
