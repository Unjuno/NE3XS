import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {database} from "./db.mjs";
const migration=readFileSync("drizzle/0032_account_cleanup.sql","utf8");
for(const size of [1000,10000,100000]){
  const {raw:db}=database(undefined,31);
  db.exec(`with recursive n(i) as (values (1) union all select i+1 from n where i<${size})
    insert into users(id,created,age) select printf('user-%030d',i),1000,1 from n;
    insert into sessions select 's'||id,id,90000 from users;
    insert into challenges select 'c'||id,id,'add','value',1,90000 from users;
    insert into idempotency_keys select id,'k','h','{}',80000 from users;
    insert into dag_seed select id,'question','answer',id from users;
    insert into daily_scratch(d,u) select '2026-12-23',id from users;`);
  const sql=["delete from sessions where u=?","delete from challenges where u=?",
    "update dag_seed set q='',a='' where author=?","delete from daily_scratch where u=?"];
  function expiry(indexed){
    const queries=["delete from sessions where expires<?","delete from challenges where expires<?",
      "delete from idempotency_keys where at<?"];
    const stmts=queries.map(s=>{
      assert.equal(db.prepare("explain query plan "+s).all(100)[0].detail.startsWith("SEARCH"),indexed);
      return db.prepare(s);
    });
    const samples=[];
    for(let i=0;i<35;i++){
      db.exec("begin");
      const start=performance.now();
      for(const stmt of stmts)assert.equal(stmt.run(100).changes,0);
      samples.push(performance.now()-start);
      db.exec("rollback");
    }
    return samples.slice(4).sort((a,b)=>a-b)[15];
  }
  function time(indexed){
    const stmts=sql.map(s=>{
      const plan=db.prepare("explain query plan "+s).all("x")[0].detail;
      assert.equal(plan.startsWith("SEARCH"),indexed,plan);
      return db.prepare(s);
    });
    const samples=[];
    for(let i=0;i<35;i++){
      const user="user-"+String(1+(i*997)%size).padStart(30,"0");
      db.exec("begin");
      const start=performance.now();
      for(const stmt of stmts)assert.equal(stmt.run(user).changes,1);
      samples.push(performance.now()-start);
      db.exec("rollback");
    }
    return samples.slice(4).sort((a,b)=>a-b)[15];
  }
  const before=time(false), sweepBefore=expiry(false);
  const t=performance.now();
  db.exec(migration);
  const build=performance.now()-t;
  const after=time(true), sweepAfter=expiry(true);
  assert.equal(db.prepare("pragma integrity_check").get().integrity_check,"ok");
  console.log({size,before,after,ratio:before/after,build,sweepBefore,sweepAfter,sweepRatio:sweepBefore/sweepAfter});
  db.close();
}
