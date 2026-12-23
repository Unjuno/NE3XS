import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {database} from "./db.mjs";
const db=database(null,41).raw;
const apply=path=>db.exec("BEGIN;"+readFileSync(path,"utf8")+"COMMIT;");
const up="drizzle/0042_compact.sql",down="tests/rollback/0042.sql";
db.exec(`insert into limits values('u:free-question',1,1700000000),('u:r123',90,1800000000);
insert into idempotency_keys values('u','request','hash','{"ok":true}',1600000000);`);
const snapshot=()=>["limits","idempotency_keys"].map(t=>db.prepare("select * from "+t+" order by 1,2").all());
const before=snapshot();
for(const path of [up,down,up]){
 apply(path);
 assert.deepEqual(snapshot(),before);
 assert.throws(()=>db.exec("insert into idempotency_keys values('u','request','other','{}',0)"),/UNIQUE/);
 assert.equal(db.prepare("update limits set n=n+1 where k='u:r123' and n<90").run().changes,0);
 assert.equal(db.prepare("pragma integrity_check").get().integrity_check,"ok");
 assert.deepEqual(db.prepare("pragma foreign_key_check").all(),[]);
}
db.exec(`insert into users(id,age,created) values('a',1,0),('b',1,0);
insert into movements values('award','mint','b',1000000,'view_reward',null,null,1,'a');`);
const getRev=u=>db.prepare("select stream_rev as n from users where id=?").get(u).n;
assert.equal(getRev('a'),0);assert.equal(getRev('b'),1);
assert.equal(db.prepare("select sum(micro) as n from emp_balance").get().n,0);
assert.equal(db.prepare("select micro from emp_balance where account='b'").get().micro,1000000);
db.close();
console.log("PASS migration, rollback, replay, receipts, quota, wallet, journal");
