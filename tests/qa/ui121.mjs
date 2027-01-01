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
test("critical feedback displaces ordinary waiting feedback",()=>{
  const f=fixture();
  f.notice("first");f.notice("a");f.notice("b");f.notice("payment issue","",true);
  assert.equal(f.output.textContent,"first");
  f.timer();assert.match(f.output.textContent,/payment issue.*1 more notices/);
  f.timer();assert.equal(f.output.textContent,"b");
});
test("full critical queue combines distinct important messages",()=>{
  const f=fixture();
  f.notice("files","",true);f.notice("reward","",true);f.notice("retry","",true);f.notice("saved","",true);
  f.timer();assert.match(f.output.textContent,/reward/);
  f.timer();assert.match(f.output.textContent,/retry\nsaved/);
});
test("expired queued messages are skipped at ten seconds",()=>{
  const f=fixture();f.notice("first");f.notice("old");
  f.advance(10000);f.timer();assert.ok(f.output.hidden);
});
test("deduplication respects question context",()=>{
  const f=fixture();f.notice("same","p");f.notice("same","");
  f.timer();assert.equal(f.output.textContent,"same");f.timer();assert.ok(f.output.hidden);
});
test("queued messages in a previous language never reappear",()=>{
  const f=fixture();f.notice("first");f.notice("old");
  f.en=false;f.timer();assert.ok(f.output.hidden);
});
test("short offline notice is not replayed after reconnection",()=>{
  const f=fixture();f.navigator.onLine=false;f.notice("first");f.notice("You are offline");
  f.navigator.onLine=true;f.timer();assert.ok(f.output.hidden);
});
