import {database} from './db.mjs';
import {readFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=database(null,33).raw;
db.exec("insert into users(id,created,age,mode,seen) values('a',unixepoch(),1,'ask',0); insert into prompts values('p','a','test','[]','ja','','adaptive',10,0,unixepoch(),unixepoch()+600,0);insert into movements values('m','mint','a',3000000,'grant',null,null,unixepoch(),null)");
for(const file of readdirSync('drizzle').filter(n=>/^003[4-8]/.test(n)).sort())
 for(const sql of readFileSync('drizzle/'+file,'utf8').split('--> statement-breakpoint')) db.exec(sql);
const used=()=>db.prepare("select exists(select 1 from first_question where u='a') or exists(select 1 from prompts where u='a') used").get().used;
assert.equal(used(),1);
db.exec("delete from prompts where id='p'");
assert.equal(used(),1);
assert.equal(db.prepare("select sum(delta_micro_emp) b from ledger_entries where account='a'").get().b,3000000);
assert.deepEqual(db.prepare("pragma foreign_key_check").all(),[]);
console.log('upgrade PASS');
