import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const source=readFileSync("nexus/ui.js","utf8");
function fixture(){
  const output={hidden:true};
  const env={document:{body:{append(o){o.parentNode=this}}},dialog:{open:false},
    $:s=>s==="main"?{append(o){o.parentNode=this}}:output,output,t:s=>s,en:false,scope:"a",active:"p",offlineMessage:()=>"offline",
    navigator:{onLine:true},timer:null,clearTimeout(){},setTimeout:f=>f};
  vm.runInNewContext(source.slice(source.indexOf("let noticeQuestion"),source.indexOf("const errors =")),env);
  return env;
}
test("three successive statuses survive, duplicate queued status coalesces",()=>{
  const f=fixture();
  for(const s of ["files","reward","reward","saved"])f.notice(s);
  assert.equal(f.output.textContent,"files");
  f.timer();assert.equal(f.output.textContent,"reward");
  f.timer();assert.equal(f.output.textContent,"saved");
  f.timer();assert.ok(f.output.hidden);
});
test("a new thread skips a stale notification",()=>{
  const f=fixture();f.notice("first");f.notice("old","p");f.notice("global");
  f.active="q";f.timer();assert.equal(f.output.textContent,"global");
});
test("queued messages do not cross accounts",()=>{
  const f=fixture();f.notice("first");f.notice("private");f.scope="b";f.timer();assert.ok(f.output.hidden);
});
test("reconnection cancels pending offline advice",()=>{
  const f=fixture();f.notice("first");f.notice("offline");f.timer();assert.ok(f.output.hidden);
});
