import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
const src=readFileSync("nexus/ui.js","utf8");
function fixture(){
  let now=100;
  const output={hidden:true};
  const main={append(o){o.parentNode=this}};
  const e={document:{body:main},dialog:{open:false},$:s=>s==="main"?main:output,
    output,t:(ja,en)=>en,scope:"a",active:"p",en:true,offlineMessage:()=>"offline",
    navigator:{onLine:true},Date:{now:()=>now},timer:null,clearTimeout(){},setTimeout:f=>f};
  vm.runInNewContext(src.slice(src.indexOf("let noticeQuestion"),src.indexOf("const errors =")),e);
  e.advance=ms=>{now+=ms};return e;
}
test("important notifications over the merge limit signal loss immediately without enlarging queue",()=>{
  const f=fixture();
  f.notice("first","",true);f.notice("second","",true);f.notice("x".repeat(639),"",true);
  f.notice("extra","",true);f.notice("another","",true);
  assert.match(f.output.textContent,/^first\n2 more important notices/);
  assert.equal(vm.runInNewContext("pendingNotices.length",f),2);
  f.timer();assert.equal(f.output.textContent,"second");
  f.timer();assert.equal(f.output.textContent,"x".repeat(639));
  f.timer();assert.ok(f.output.hidden);
});
test("overflow indicator clears on account or language change",()=>{
  const f=fixture();
  f.notice("first","",true);f.notice("second","",true);f.notice("x".repeat(639),"",true);
  f.notice("extra","",true);
  f.scope="b";f.notice("new account");
  assert.equal(f.output.textContent,"new account");
  f.timer();assert.ok(f.output.hidden);
});
test("defensive full queue overflow discloses count without disclosing another context",()=>{
  const f=fixture();
  f.notice("visible","",true);
  // Model a saturated queue at the defensive branch. Normal pruning admits
  // only global/current-thread contexts, so distinct IDs cannot fill it.
  vm.runInNewContext('pruneNotices=()=>{}; for(let i=0;i<4;i++)pendingNotices.push({id:"other"+i,important:true,s:"private"+i})',f);
  f.notice("extra","p",true);
  assert.match(f.output.textContent,/1 more important notices/);
  assert.doesNotMatch(f.output.textContent,/private|extra/);
  assert.equal(vm.runInNewContext("pendingNotices.length",f),4);
});
