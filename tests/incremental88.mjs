import {database} from './db.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {raw:db}=database(null,38);
const migrate=name=>db.exec(readFileSync(name,'utf8'));
migrate('drizzle/0039_market.sql');
migrate('drizzle/0040_receipts.sql');
db.exec(`INSERT INTO users(id,created,age) VALUES('a',unixepoch(),1),('b',unixepoch(),1);
INSERT INTO movements VALUES('seed','mint','a',10000,'fixture',NULL,NULL,unixepoch(),NULL);`);
migrate('drizzle/0041_incremental.sql');
const check=()=>{
 for(const [a,b] of [['SELECT * FROM routing_source WHERE received>0','SELECT * FROM routing_stats WHERE received>0'],['SELECT account,sum(delta_micro_emp) FROM ledger_entries GROUP BY account','SELECT * FROM emp_balance']])
 for(const [x,y] of [[a,b],[b,a]])assert.equal(db.prepare(x+' EXCEPT '+y).get(),undefined);
};
for(let i=0;i<32;i++)db.exec(`INSERT INTO prompts VALUES('p${i}','a','test','[]','ja','tag','adaptive',1,0,unixepoch(),unixepoch()+900,0);
INSERT INTO assignments VALUES('p${i}','b','test',1000,0);`);
for(let i=31;i>=0;i--){
 db.exec(`INSERT INTO responses VALUES('r${i}','p${i}','b','first',1010,NULL,0);`);
 check();
}
db.exec("INSERT INTO responses VALUES('again','p31','b','again',1015,4,0); UPDATE responses SET rating=5 WHERE id='r30';");
check();
db.exec("DELETE FROM responses WHERE id='r30';");
check();
for(let i=0;i<1000;i++)db.prepare("INSERT INTO movements VALUES(?,'a','b',1,'fixture',NULL,NULL,unixepoch(),NULL)").run('m'+i);
check();
db.exec("BEGIN; INSERT INTO movements VALUES('x','a','b',1,'fixture',NULL,NULL,unixepoch(),NULL); ROLLBACK;");
check();
assert.equal(db.prepare("select micro from emp_balance where account='a'").get().micro,9000);
console.log('PASS 32 assignments, tied timestamps, reverse arrivals, repeat, rating, deletion, 1000 transfers and rollback');
db.close();
