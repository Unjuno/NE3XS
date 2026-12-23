import assert from "node:assert/strict";
import {monitor,policy} from "../nexus/headroom.mjs";
const real=Date.now;
let clock=100000;
Date.now=()=>clock;
try{
 const local=monitor();
 for(const [n,price] of [[1,1],[39,2],[77,3],[109,5]]){
  for(let i=0;i<n;i++)local.enter();
  assert.equal(local.read().prices[1],price);
  for(let i=0;i<n;i++)local.leave();
  assert.equal(local.read().prices[1],price);
 }
 clock+=30000;
 assert.equal(local.read().prices[1],1);
 for(let i=1;i<200;i++){
   const a=policy((i-1)/128),b=policy(i/128);
   assert(a.goal>=b.goal&&a.wave>=b.wave&&a.fan>=b.fan);
   assert(a.prices.every((p,k)=>p<=b.prices[k]));
 }
 console.log("PASS tiers, release after spike, price and fan-out monotonicity");
}finally{Date.now=real}
