import {database} from './db.mjs';
import {replica} from '../nexus/replica.mjs';
import {verifiedRows} from '../nexus/recover.mjs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const prior=process.env.CURRENT_ONLY?null:await import('data:text/javascript;base64,'+execFileSync('git',['show','acea2e5:nexus/replica.mjs']).toString('base64'));
const users=['a','b','c','d'],keys=users.map(()=>crypto.getRandomValues(new Uint8Array(32)));
let hashes=0;
const hash=crypto.subtle.digest.bind(crypto.subtle);
crypto.subtle.digest=(...args)=>{hashes++;return hash(...args)};
function setup(legacy){
 const db=database(),raw=db.raw;
 if(legacy){
 raw.exec('DROP TRIGGER emp_forget;DROP INDEX emp_src_cursor;DROP INDEX emp_dst_cursor;ALTER TABLE emp_heads DROP COLUMN audited;ALTER TABLE emp_heads DROP COLUMN raw_hash;ALTER TABLE emp_heads DROP COLUMN cursor_id;');
 }
 let read=0,allRead=0,now=200000;
 const sql=(s,...a)=>db.prepare(s).bind(...a);
 const one=(...a)=>{let r=sql(...a).first();if(r)allRead++;return r};
 const all=(...a)=>{let r=sql(...a).all().results;if(a[0].includes('from movements'))read+=r.length;allRead+=r.length;return r};
 const sync=async u=>(legacy?prior.replica:replica)({u,now,db,sql,one,all,key:keys[users.indexOf(u)],b:{enabled:true,join:true,checks:[]}});
 const add=(start,end)=>{for(let i=start;i<end;i++)for(const u of users)
 sql("insert into movements values(?,'mint',?,?,'mine',null,?,?,null)",u+i,u,100+i,u+i,i).run()};
 for(const u of users)sql('insert into users(id,created,age) values(?,1,1)',u).run();
 const run=async(label,n=1)=>{
   hashes=read=allRead=0;
   const start=process.cpuUsage();
   for(let i=0;i<n;i++)for(const u of users)assert.equal((await sync(u)).warning,undefined);
   const cpu=process.cpuUsage(start);
   return {label,read,allRead,hashes,cpuMs:(cpu.user+cpu.system)/1000};
 };
 return {raw,sync,run,add,advance:()=>now+=86401};
}
for(const legacy of prior?[true,false]:[false]){
 const x=setup(legacy);x.add(0,124);await x.run('warm',2);
 for(let j=0;j<3;j++)console.log(legacy,await x.run('unchanged',4));
 x.add(124,125);console.log(legacy,await x.run('one added'));
 if(legacy)continue;
 x.add(125,600);console.log(await x.run('600 per account'));
 x.advance();console.log(await x.run('full'));
 const {raw}=x;
 const original=raw.prepare('select rowid,* from movements order by rowid').all();
 const wallets=raw.prepare('select * from wallets order by user_id').all();
 raw.exec('DROP TRIGGER immutable_d;DROP TRIGGER immutable_u;');
 for(const [i,u] of users.entries()){
  const id=u+'3';
  if(i%2)raw.prepare("delete from movements where id=?").run(id);
  else if(!i)raw.prepare("update movements set amount=amount+1 where id=?").run(id);
  else raw.prepare("update movements set issuer='changed' where id=?").run(id);
 }
 // Old corruption is intentionally invisible to the incremental read.
 for(const u of users)assert.equal((await x.sync(u)).warning,undefined);
 x.advance();
 const restored=setup(false).raw;
 for(const [i,u] of users.entries()){
   assert.equal((await x.sync(u)).warning,'LEDGER_GAP');
   const head=raw.prepare('select * from emp_heads where u=?').get(u);
   const parts=raw.prepare('select * from emp_segments where u=? order by upto').all(u);
   await assert.rejects(verifiedRows(head,parts.slice(1),keys[i]));
   const rows=await verifiedRows(head,parts,keys[i]);
   for(const row of rows)restored.prepare('insert into movements(rowid,id,src,dst,amount,kind,p,r,at,issuer) values(?,?,?,?,?,?,?,?,?,?)').run(...row);
 }
 assert.deepEqual(restored.prepare('select rowid,* from movements order by rowid').all(),original);
 assert.deepEqual(restored.prepare('select * from wallets order by user_id').all(),wallets);
 console.log('PASS 4 gaps; restored 2400 full rows and wallets; incomplete backup rejected');
}
