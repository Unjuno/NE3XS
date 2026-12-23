import { api, reward, tokens } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
const DB = database(),
  q = (s) => DB.raw.prepare(s),
  M = 1e6,
  now = Math.floor(Date.now() / 1000);
const persons = [];
for (let i = 0; i < 11; i++) {
  const u = id(),
    token = id();
  persons.push({ u, token });
  q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
    u,
    i === 3 ? now : now - 200000,
    "ask",
    0,
  );
  q("insert into sessions values(?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    u,
    now + 600,
  );
  q(
    "insert into movements values(?,'mint',?,10000000,'grant',null,null,?,null)",
  ).run(id(), u, now);
}
const [a, b, c, d] = persons;
async function call(
  who,
  path,
  body,
  key = id(),
  origin = "https://example.org",
) {
  let r = await api(
    new Request("https://example.org/api/" + path, {
      headers: {
        cookie: "__Host-ne3xs=" + who.token,
        "X-NE3XS-Client": "1",
        "content-type": "application/json",
        Origin: origin,
        "Idempotency-Key": key,
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    }),
    { DB },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = (w) => call(w, "sync/events");
const prompt={body:"A question",lang:"ja",context:[],tag:"",n:3,kind:"adaptive",priority:1,bounty:0,days:1};
await sync(a);
q("update market set fee=0,sampled=unixepoch()").run();
const balance=()=>q("select available_micro_emp v from wallets where user_id=?").get(a.u).v/M;
async function post(goal="metered"){
 const key=id(),body={...prompt,goal,priority:2,fee:0};
 // New metered purchases are retired. Seed a pre-existing contract.
 assert.equal((await call(a,"prompt",body,key)).error,"INVALID_INPUT");
 const r={id:id()};
 q("insert into prompts values(?,?,?,'[]','ja','','adaptive',3,2,unixepoch(),unixepoch()+86400,0)").run(r.id,a.u,body.body);
 q("insert into metered_extra values(?)").run(r.id);
 for(const [i,w] of persons.slice(1).entries())
   q("insert or ignore into assignments values(?,?,?,unixepoch(),0)").run(r.id,w.u,"A00"+i);
 return r.id;
}
const reply=(w,p,k=id())=>call(w,"reply",{p,body:"An answer",ask:0},k);
const count=p=>q("select count(*) n from movements where p=? and kind='utility' and r is not null").get(p).n;
const p=await post();
assert.equal(balance(),10);
assert.equal((await reply(b,p)).status,200);
assert.equal(balance(),10);
DB.raw.exec("create trigger fault after insert on movements when new.kind='extra_share' begin select raise(abort,'TEST_FAULT'); end");
const retry=id();
await assert.rejects(reply(c,p,retry),/UNAVAILABLE/);
assert.equal(balance(),10);
assert.equal(q("select count(*) n from responses where p=?").get(p).n,1);
DB.raw.exec("drop trigger fault");
console.log("PASS rollback after injected debit failure");
const key=retry,pair=await Promise.all([reply(c,p,key),reply(c,p,key)]);
assert.equal(count(p),1);
assert.equal(balance(),9);
assert.equal((await reply(c,p,key)).status,200);
q("update responses set at=at-10 where p=?").run(p);
assert.equal((await reply(c,p)).status,409);
assert.equal(count(p),1);
// Repeat the same API race on independent connections backed by a temporary SQLite file.
const {backup,DatabaseSync}=await import("node:sqlite");
const {Worker}=await import("node:worker_threads");
const {mkdtempSync,rmSync}=await import("node:fs");
const dir=mkdtempSync("/tmp/emp-race-");
try {
 const file=dir+"/db.sqlite";
 await backup(DB.raw,file);
 const gate=new Int32Array(new SharedArrayBuffer(4));
 const jobs=persons.slice(3).map(w=>new Promise((resolve,reject)=>{
   const worker=new Worker(new URL("./emp-connection.mjs",import.meta.url),{workerData:{file,w,p,gate}});
   worker.on("error",reject);
   worker.on("exit",code=>code?reject(Error("worker "+code)):resolve());
 }));
 await Promise.all(jobs);
 const copy=new DatabaseSync(file);
 assert.equal(copy.prepare("select count(*) n from responses where p=?").get(p).n,10);
 assert.equal(copy.prepare("select count(*) n from movements where p=? and kind='utility' and r is not null").get(p).n,5);
 assert.equal(copy.prepare("select available_micro_emp v from wallets where user_id=?").get(a.u).v,5*M);
 assert.equal(copy.prepare("select sum(amount) n from movements where p=? and kind='extra_share'").get(p).n,4*M);
 copy.close();
 console.log("PASS 8 concurrent SQLite connections, 4 remaining paid slots");
}finally{rmSync(dir,{recursive:true,force:true});}
const wave=await Promise.all(persons.slice(3).map(w=>reply(w,p)));
assert(wave.every(r=>r.status===200),JSON.stringify(wave));
assert.equal(count(p),5);
assert.equal(balance(),5);
console.log("PASS same-key race",pair.map(r=>r.status),"repeat rejected, 8 simultaneous replies, 5 charges");
const p2=await post();
q("insert into movements values(?,?,'sink',3000000,'utility',null,null,unixepoch(),null)").run(id(),a.u);
const wave2=await Promise.all(persons.slice(1).map(w=>reply(w,p2)));
assert(wave2.every(r=>r.status===200));
assert.equal(count(p2),2);
assert.equal(balance(),0);
assert.equal(q("select count(*) n from responses where p=?").get(p2).n,10);
assert.equal(q("select sum(delta_micro_emp) s from ledger_entries").get().s,0);
console.log("PASS first-answer race, 10 responses with 2 EMP, ledger balanced");
DB.raw.close();
