import { database } from "./db.mjs";
import assert from "node:assert/strict";
const db = database().raw;
const check = () => {
  const stored = db.prepare("select * from routing_stats where u='r'").get();
  const expected = db.prepare("select * from routing_source where u='r'").get();
  assert.deepEqual(stored, expected);
  if (stored) assert.ok(JSON.parse(stored.signals).length <= 24);
};
db.exec("insert into users(id,created,age) values('r',1,1),('a',1,1)");
for (let i = 0; i < 31; i++) {
  db.prepare(
    "insert into prompts values(?,'a','hello','[]','ja',?,'adaptive',3,0,100,500,1)",
  ).run("p" + i, "tag" + i);
  db.prepare(
    "insert or ignore into assignments values(?,'r','Human #0000',?,0)",
  ).run("p" + i, i === 26 ? 7 : Math.floor(i / 2));
  check();
}
for (const sql of [
  "update assignments set skip=1 where p='p24'",
  "insert into responses values('one','p28','r','hello',31,null,null)",
  "insert into responses values('two','p28','r','hello',32,4,null)",
  "update responses set rating=5 where id='one'",
  "update prompts set tag='',body='' where prompts.id='p27'",
  "delete from responses where p='p28'",
  "delete from assignments where p='p28'",
  "update users set active=0 where id='r'",
]) {
  db.exec(sql);
  check();
}
assert.equal(db.prepare("pragma foreign_key_check").all().length, 0);
console.log(
  "PASS rollup, ties, late arrival, 24 limit, skip, multi-reply, rating, redaction, retirement, deletion",
);
