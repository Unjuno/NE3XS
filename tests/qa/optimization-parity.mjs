import test from "node:test";
import assert from "node:assert/strict";
import {quote,score} from "../../nexus/api.mjs";
const enc=new TextEncoder();
const oldQuote=b=>(b.goal==="metered"?0:[0,2,5][b.priority])+(b.days-1)*2+
  (b.kind==="broadcast"?b.n>15?20:10:b.kind==="multicast"?Math.max(0,b.n-3):0)+
  (b.context.length>64||enc.encode(b.context.join("")).length>65536?8:
   b.context.length>32||enc.encode(b.context.join("")).length>32768?3:0);
test("EMP quote retains every count, byte and mode boundary",()=>{
  for(const context of [[],[""],...Array.from([31,32,33,64,65],n=>Array(n).fill("a")),
    ...Array.from([32767,32768,32769,65535,65536,65537],n=>["a".repeat(n)]),
    ["日".repeat(10923)],["😀".repeat(16384)],["\ud83d","\ude00"]])
    for(const priority of [0,1,2])for(const days of [1,7])for(const kind of ["adaptive","unicast","multicast","broadcast"])
      for(const n of [1,3,15,16])for(const goal of [undefined,"metered"])
        {const b={context,priority,days,kind,n,goal};assert.equal(quote(b),oldQuote(b));}
});
test("routing score preserves Jaccard semantics, random draw and weights",t=>{
  t.mock.method(Math,"random",()=>.125);
  const tags=[""," ",",、","a","A","a,a,b","A、b","b c","日本語","a 日本語"];
  for(const tag of tags)for(const other of tags){
    const a=new Set(tag.toLowerCase().split(/[,、 ]+/).filter(Boolean));
    const b=new Set(other.toLowerCase().split(/[,、 ]+/).filter(Boolean));
    const overlap=tag===other?/[^,、 ]/.test(tag)?1:.5:a.size?[...a].filter(x=>b.has(x)).length/new Set([...a,...b]).size:.5;
    const c={tags:other,total:8,count:2,answered:4,received:7,busy:1,cap:3};
    const expected=.35*overlap+.25*(c.total+17.5)/(c.count+5)/5+.2*(c.answered+1)/(c.received+2)+.1*(1-c.busy/c.cap)+.1*.125;
    assert.equal(score(c,tag),expected);
  }
});
