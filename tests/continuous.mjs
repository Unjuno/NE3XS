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
