import assert from "node:assert/strict";
import { q,persons,a,b,c,d,root,call,sync } from "./handoff-fixture.mjs";
assert.equal((await call(a,'opinion',{p:root})).status,200);
await sync(c);
const recipient=()=>q('select recipient from opinion_queue').get()?.recipient;
assert.equal(recipient(),c.u);
await sync(d);
assert.equal(recipient(),c.u);
if(process.argv[2]==='skip'){
 assert.equal((await call(c,'skip',{p:root})).status,200);
 assert.equal(recipient(),null);
}else{
 q("update users set seen=unixepoch()-46 where id=?").run(c.u);
}
q("update users set seen=0 where id=?").run(d.u);
await Promise.all([sync(d),sync(d)]);
assert.equal(recipient(),d.u);
assert.equal(q('select skip from assignments where p=? and u=?').get(root,c.u).skip,1);
assert.notEqual((await call(c,'reply',{p:root,body:'遅れた回答',ask:0})).status,200);
assert.equal((await call(d,'reply',{p:root,body:'私の回答です',ask:0})).status,200);
assert.equal(recipient(),undefined);
assert.deepEqual(q("select u from responses order by rowid").all().map(r=>r.u),[b.u,d.u]);
assert.equal((await call(a,'opinion',{p:root})).status,200);
q("update users set seen=0").run();
for(const w of persons) await sync(w);
assert.equal(recipient(),null);
assert.equal((await call(a,'close',{p:root})).status,200);
assert.equal(recipient(),undefined);
console.log('PASS',process.argv[2], 'duplicate sync, stale answer, exhausted pool, close');
