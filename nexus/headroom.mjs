// Worker-local pressure proxy, not a provider quota. Hold recent peaks to
// prevent switching tiers between consecutive sync and post requests.
export const fixed={prices:[0,2,5],fan:3,wave:12,goal:5};
const levels=[
 {prices:[0,1,3],fan:3,wave:12,goal:5},
 fixed,
 {prices:[0,3,7],fan:2,wave:4,goal:2},
 {prices:[0,5,10],fan:1,wave:2,goal:1}
];
export function policy(load){
 return levels[load<0.3?0:load<0.6?1:load<0.85?2:3];
}
export function monitor(){
 let active=0,peak=0,last=0;
 function decay(){
   const now=Date.now();
   peak*=Math.exp(-Math.max(0,now-last)/15000);
   last=now;
 }
 return {
   enter(){active++},
   read(){decay(); peak=Math.max(peak,active/128);return policy(peak)},
   // Read-only hint. Do not change the sampled peak, prices or fan-out.
   get congested(){return policy(Math.max(active/128,peak))!==levels[0]},
   leave(){active--}
 };
}
export const local=monitor();
