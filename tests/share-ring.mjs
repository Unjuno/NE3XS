import { api, reward, tokens } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import assert from "node:assert/strict";
import { randomUUID as id, createHash } from "node:crypto";
async function ring(extraShareMicro){
const DB = database(),
  q = (s) => DB.raw.prepare(s),
  M = 1e6,
  now = Math.floor(Date.now() / 1000);
const persons = [];
for (let i = 0; i < 4; i++) {
  const u = id(),
    token = id();
  persons.push({ u, token });
  q("insert into users(id,created,age,mode,seen) values(?,?,1,?,?)").run(
    u,
    now - 200000,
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
    { DB,extraShareMicro },
  );
  let v = await r.json();
  if (r.status === 503) throw Error(path + " " + JSON.stringify(v));
  return { ...v, status: r.status };
}
const sync = (w) => call(w, "sync/events");
const prompt={body:"A question",lang:"ja",context:[],tag:"",n:3,kind:"adaptive",priority:1,bounty:0,days:1};
await sync(a);
q("update market set factor=1,fee=0,sampled=unixepoch()").run();
function totals(){
 const {mint,burn,paid}=q(`select coalesce(sum(amount) filter(where kind in ('mine','shortage')),0) mint,
 coalesce(sum(amount) filter(where dst='sink'),0) burn,
 coalesce(sum(amount) filter(where kind='extra_share'),0) paid from movements`).get();
 const total=q("select sum(available_micro_emp) n from wallets").get().n;
 assert.equal(total,40*M+mint-burn);
 return {mint:mint/M,burn:burn/M,paid:paid/M,total:total/M};
}
const first=[],extra=[];
for(let i=0;i<4;i++){
 const owner=persons[i];
 const post=await call(owner,"prompt",{...prompt,priority:2,goal:"metered",fee:0});
 assert.equal(post.status,200,JSON.stringify(post));
 for(let j=1;j<=3;j++){
   const responder=persons[(i+j)%4];
   q("insert into assignments values(?,?,?,unixepoch(),0)").run(post.id,responder.u,"A00"+j);
   const r=await call(responder,"reply",{p:post.id,body:"Synthetic substantial text for a reply",ask:0});
   assert.equal(r.status,200,JSON.stringify(r));
   (j===1?first:extra).push([owner,r.id]);
 }
}
const before=totals();
assert.equal(before.paid,8*extraShareMicro/M);
assert.equal(before.burn,(M-extraShareMicro)*8/M);
async function rate(list){
 for(const [owner,r] of list)assert.equal((await call(owner,"rate",{r,q:5})).status,200);
 return totals();
}
const afterExtra=await rate(extra);
if(extraShareMicro)assert.equal(afterExtra.mint,0);
const afterAll=await rate(first);
assert.deepEqual(afterAll,before);
console.log(JSON.stringify({extraShareMicro,before,afterExtra,afterAll}));
DB.raw.close();
}
for(const share of [0,500000,800000,900000])await ring(share);
