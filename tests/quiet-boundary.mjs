import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
const source=readFileSync('nexus/ui.js','utf8');
const label=source.slice(source.indexOf('function leaseLabel()'),source.indexOf('document.addEventListener("visibilitychange", leaseLabel)'));
const hint={}, p={id:"q",opinion:2,extraUntil:100,expires:300};
const ctx={mode:"answer",active:"q",lastEditedPrompt:"q",touched:0,
 data:{prompts:[p],replies:[]},document:{hidden:false},$:()=>hint,
 t:s=>s, clearTimeout(){}, setTimeout(){},leaseTimer:null};
runInNewContext(label,ctx);
function check(left,idle,expected){
 ctx.performance={now:()=>idle};ctx.serverSeconds=()=>100-left;
 ctx.leaseLabel();assert.equal(!hint.hidden,expected);assert.equal(!!hint.textContent,expected);
}
check(10.01,10000,false);
check(10,5999,false);
check(10,6000,true);
check(9,0,false);
check(3,6000,true);
check(0,10000,false);
ctx.document.hidden=true;check(5,6500,false);
ctx.document.hidden=false;ctx.data.replies.push({mine:true,p:"q"});check(5,6500,false);
console.log('PASS notice boundaries, resume, expiry, background, submitted');
