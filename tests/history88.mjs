import {fixture} from './fixture85.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
for(const version of [87,88]){
 const {db,mf}=await fixture(38);
 try{
 for(const name of ['0039_market','0040_receipts',...(version===88?['0041_incremental']:[])])
 for(const s of readFileSync('drizzle/'+name+'.sql','utf8').split('--> statement-breakpoint'))await db.prepare(s.trim()).run();
 await db.prepare("insert into users(id,created,age) values('alice',unixepoch(),1),('bob',unixepoch(),1)").run();
 for(let n=0;n<1000;n+=100)await db.batch(Array.from({length:100},(_,i)=>db.prepare("insert into movements values(?,'mint','alice',1000000,'fixture',null,null,unixepoch(),null)").bind('grant'+(n+i))));
 const reads=[],debits=[];
 for(let n=0;n<5;n++){
  const q=await db.prepare("select available_micro_emp from wallets where user_id='alice'").all();
  assert.equal(q.results[0].available_micro_emp,1e9-n);
  reads.push(q.meta.rows_read);
  const w=await db.prepare("insert into movements values(?,'alice','bob',1,'fixture',null,null,unixepoch(),null)").bind('debit'+n).run();
  debits.push(w.meta.rows_read);
 }
 console.log({version,reads,debits});
 }finally{await mf.dispose()}
}
