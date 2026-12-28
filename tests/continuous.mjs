import assert from 'node:assert/strict';
import {continuous} from '../nexus/diagnostic.mjs';
const rows=[];
let calls=0;
const observe=continuous(event=>rows.push(event));
const raw={
 prepare:()=>({all:async()=>{calls++;return {results:[{n:7}],meta:{rows_read:2,rows_written:1}}}}),
 batch:async entries=>Promise.all(entries.map(s=>s.all()))
};
const db=observe(raw,'http');
assert.equal(await db.prepare('').first('n'),7);
await db.batch(Array.from({length:63},()=>db.prepare('')));
assert.equal(calls,64);
assert.equal(rows.at(-1).rowsRead,128);
assert.equal(rows.at(-1).rowsWritten,64);
assert(rows.at(-1).complete);
await observe({prepare:()=>({all:async()=>({results:[]})})},'missing').prepare('').all();
assert(!rows.at(-1).complete);
await assert.rejects(observe({prepare:()=>({run:async()=>{throw Error('test')}})},'failed').prepare('').run());
assert(!rows.at(-1).complete);

// Reuse the adapter only in its own binding, transport and observer scope.
const {observedBinding}=await import('../nexus/diagnostic.mjs');
const seen=[], other=[];
const record=(...data)=>seen.push(data);
const diagnostic=observedBinding(raw,'socket',record);
assert.equal(diagnostic,observedBinding(raw,'socket',record));
assert.notEqual(diagnostic,observedBinding({...raw},'socket',record));
assert.notEqual(diagnostic,observedBinding(raw,'http',record));
const second=observedBinding(raw,'socket',(...data)=>other.push(data));
assert.notEqual(diagnostic,second);
assert.equal(observe(diagnostic,'socket'),observe(diagnostic,'socket'));
assert.notEqual(observe(diagnostic,'socket'),observe(diagnostic,'http'));
assert.equal(await diagnostic.prepare('').first('n'),7);
assert.deepEqual(seen,[['socket',2,1]]);
assert.deepEqual(other,[]);
await second.batch([second.prepare('')]);
assert.deepEqual(other,[['socket',2,1]]);
assert.equal(seen.length,1);
