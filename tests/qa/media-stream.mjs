import assert from "node:assert/strict";
import test from "node:test";
import {stage} from "../../nexus/post-media.mjs";
const never=()=>{throw Error("invalid media touched storage")};
function upload(body,parts="46"){
  return stage({req:{body,headers:new Headers({"Content-Type":"application/octet-stream","X-NE3XS-Parts":parts})},
    env:{BUCKET:{put:never}},sql:never,u:"fixture",now:0,pressure:0});
}
test("oversized streaming upload cancels immediately and releases the reader",async()=>{
  let canceled=0;
  const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array(47))},cancel(){canceled++}});
  await assert.rejects(upload(stream),{message:"MEDIA_LIMIT",status:413});
  assert.equal(canceled,1);
  assert.equal(stream.locked,false);
});
test("truncated or unsupported media never touches storage",async()=>{
  for(const size of [16,46]){
    const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array(size));c.close()}});
    await assert.rejects(upload(stream),{message:"MEDIA_FORMAT",status:400});
    assert.equal(stream.locked,false);
  }
});
