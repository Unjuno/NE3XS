import {database} from './db.mjs';
import assert from 'node:assert/strict';
import {replica,chain,digest} from '../nexus/replica.mjs';
const db=database();
const sql=(s,...args)=>db.prepare(s).bind(...args);
const key=crypto.getRandomValues(new Uint8Array(32));
const sync=(u,checks=[],enabled=true,repair,join=true)=>replica({u,b:{checks,enabled,repair,join},now:200000,db,key,sql,
  one:(...a)=>sql(...a).first(),all:(...a)=>sql(...a).all().results});
for(const u of ['a','b','c','d'])db.raw.prepare('insert into users(id,created,age) values(?,1,1)').run(u);
const rows=[];
for(let i=0;i<39;i++){
 const kind=i===0?'grant':'shortage';
 db.raw.prepare("insert into movements values(?,'mint','a',?,?,?,null,?,null)").run(String(i),i+1,kind,i?'q'+i:null,i);
 rows.push([String(i),kind,i,i+1]);
}
const first=await sync('a');
assert.equal(first.confirmed,0);
for(const u of ['b','c','d'])await sync(u);
await sync('a');
let copy;
for(const u of ['b','c','d']){
 const r=await sync(u);
 copy=r.copies.find(x=>x.box===first.box);
 assert.ok(copy);
 assert.deepEqual(Object.keys(copy).sort(),['box','slot']);
 await sync(u,[{slot:copy.slot,digest:await digest(copy.box)}]);
}
assert.equal((await sync('a')).confirmed,3);
const k=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['decrypt']);
async function recover(box){
 assert.equal(await digest(box),first.checksum);
 const bytes=Buffer.from(box,'hex');
 return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12)},k,bytes.subarray(12))));
}
await assert.rejects(recover('ff'+copy.box));
for(let i=0;i<39;i++){
 await assert.rejects(chain(rows.filter((_,j)=>i!==j),first),/LEDGER_GAP/);
 assert.deepEqual(await recover(copy.box),rows);
}
await assert.rejects(chain(rows.map((r,i)=>i===2?[...r,1]:r),first),/LEDGER_GAP/);
db.raw.exec("update emp_heads set box='00' where u='a'");
assert.equal((await sync('a')).warning,'RELAY_DAMAGE');
assert.ok((await sync('d')).requests.includes(copy.slot));
await sync('d',[],true,{slot:copy.slot,box:'00'});
assert.equal((await sync('a')).warning,'RELAY_DAMAGE');
await sync('d',[],true,copy);
assert.equal((await sync('a')).box,first.box);
await sync('b',[],false);
assert.ok((await sync('b',[],true,undefined,false)).off);
assert.equal((await sync('a')).confirmed,1); // D reported an empty inventory during repair.
await sync('a',[],false);
assert.equal(sql("select count(*) n from emp_copies where host='a' or owner='a'").first().n,0);
console.log('PASS 39/39 synthetic omissions, 39/39 decryptions, altered row, damaged copy, consent and replication');
// Yesterday's same time beats the fallback; no time-zone or profile data.
for(const [id,age] of [['w',0],['x',600],['y',86400],['z',36000]]){
 sql('insert into users(id,created,age) values(?,1,1)',id).run();
 sql('insert into emp_hosts values(?,?)',id,200000-age).run();
}
sql('update emp_hosts set seen=1 where u in (?,?,?)','b','c','d').run();
await sync('a');
assert.deepEqual(sql("select host from emp_copies where owner='a' order by host").all().results.map(x=>x.host),['w','x','y']);
console.log('PASS recent and prior-day window');
