import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const src=readFileSync('nexus/ui.js','utf8');
const section=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
let now=1e6, opens=0, syncs=0, listener={};
class Fake extends EventTarget{
 constructor(){super();opens++;this.readyState=0;queueMicrotask(()=>{this.readyState=1;this.dispatchEvent(new Event('open'))})}
 close(){this.readyState=3}
}
const ctx={group:null,recordLimit:()=>{},updateRouteStatus:()=>{},location:{host:'localhost'},window:{WebSocket:Fake,addEventListener:(key,f)=>listener[key]=f},WebSocket:Fake,
 Date:{now:()=>now},document:{hidden:false},navigator:{onLine:true},data:{pressure:0},
 offline:false,postLogin:false,busy:false,syncing:false,readingLive:false,wire:null,wireVersion:0,
 sync:async()=>{syncs++},setTimeout,clearTimeout,t:s=>s,$:()=>({classList:{toggle(){}}})};
runInNewContext(section('let streamSocket,','window.addEventListener("pagehide"')+
 section('window.addEventListener("offline", () => {','document.addEventListener("visibilitychange"'),ctx);
listener.offline();
await Promise.all(Array.from({length:8},()=>listener.online()));
assert.deepEqual([opens,syncs],[1,1]);
listener.offline();await listener.online();assert.equal(opens,1);
now+=61000;ctx.document.hidden=true;listener.offline();await listener.online();assert.equal(opens,1);
ctx.document.hidden=false;ctx.data.pressure=3;await listener.online();assert.equal(opens,1);
ctx.data.pressure=0;listener.offline();await listener.online();assert.equal(opens,2);
runInNewContext("streamSocket",ctx).onclose({reason:'pause'});now+=1000;listener.offline();await listener.online();assert.equal(opens,2);
ctx.deferLive();const delay=runInNewContext('retryLive',ctx)-now;
assert(delay>=5000 && delay<=5500);
now+=6000;ctx.liveRead(null);assert.equal(opens,2,'a server pause outlasts a network retry');
now+=60000;ctx.liveRead(null);assert.equal(opens,3);
console.log('PASS coalescing, flap cooldown, hidden, pressure, pause, backoff');
// A disconnect during an in-flight poll used to arm a 30s offline timer.
// Ensure a subsequent online event interrupts it on its first local tick.
const timers=[];
let attempts=0;
const sim={connectionFailures:1,retryReadAt:0,recordLimit:()=>{},Date:{now:()=>now}, performance:{now:()=>now},document:{hidden:false},
 navigator:{onLine:true},data:{pressure:0,prompts:[],replies:[]}, mode:"ask",active:"thread",
 busy:false,syncing:false,recovering:false,offline:false,networkEpoch:0,catchupAt:0,
 normalCadenceAt:0,sideRoot:"",streamSocket:null,transfer:false,quietSince:0,
 bridgeOpening:()=>false, setTimeout:(fn,delay)=>timers.push([fn,delay]),
 sync:async()=>{attempts++;sim.offline=true}};
runInNewContext(section('async function loop() {','setTimeout(loop, 1500);'),sim);
await sim.loop();
assert.equal(timers.length,1);
sim.networkEpoch++;sim.offline=false;sim.catchupAt=now;
while(now<sim.catchupAt+3500 && attempts===1){
 const [fn,delay]=timers.shift();
 now+=delay;
 await fn();
 assert.equal(timers.length,1);
}
assert.equal(attempts,2);
assert(now-sim.catchupAt<=2200);
console.log('PASS stale offline timer interrupted; single polling chain');
