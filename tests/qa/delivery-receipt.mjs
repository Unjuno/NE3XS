// Actual browser submit & HTTP functions, compiled Worker and disposable SQLite.
// Discard the response after the Worker commits, then recreate the editor.
import {createHash, randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import assert from "node:assert/strict";
import test from "node:test";
import {database} from "../db.mjs";
import {checkpoint, migrateSQLite} from "./schema.mjs";
import worker from "../../dist/server/index.js";

const source = readFileSync("nexus/ui.js","utf8");
function section(a,b) {
  const i=source.indexOf(a), j=source.indexOf(b,i);
  assert(i>=0 && j>i);
  return source.slice(i,j);
}
const submit =
  section("async function observedRequest", "const $ =") +
  section("function memoKey", "function memo(") +
  section("async function uploadBundle", "function fileLinks") +
  section("async function fallback", "const btn =") +
  section("const pendingDrafts=", '$("#composer").onsubmit') +
  "\n;({submitDraft,api,draftHash})";
const origin="https://example.test";
const question={kind:"adaptive",body:"receipt test",tag:"",lang:"ja",days:1,n:3,fee:3,priority:0,bounty:0,context:[]};

for(const loss of ["before-headers","body-lost","invalid-json","requoted"]){
  test("explicit retry recovers a committed prompt, reply, tip and reward: "+loss,async t=>{
    const DB=migrateSQLite(database(null,checkpoint)), q=sql=>DB.raw.prepare(sql);
    t.after(()=>DB.raw.close());
    const store=new Map(), keys=[], events=[];
    const sessionStorage={
      setItem:(k,v)=>store.set(k,v),getItem:k=>store.get(k),removeItem:k=>store.delete(k)
    };
    function actor(mode){
      const uid=randomUUID(), token=randomUUID();
      q("insert into users(id,created,age,mode,lang,seen) values(?,unixepoch()-700000,1,?,'ja',unixepoch())").run(uid,mode);
      q("insert into sessions values(?,?,unixepoch()+600)").run(createHash("sha256").update(token).digest("hex"),uid);
      return {uid,token};
    }
    const owner=actor("ask"), reader=actor("answer");
    const funds=loss==="requoted"?5000000:10000000;
    q("insert into movements values(?,'mint',?,?,'grant',null,null,unixepoch(),null)").run(randomUUID(),owner.uid,funds);
    let syncs=0;
    function editor(who,cut){
      return runInNewContext(submit,{
        crypto,sessionStorage,TextEncoder,btoa,AbortSignal,scope:who.uid,data:{},
        revision:"",streamSocket:null,navigator:{onLine:true},t:x=>x,
        sync:()=>syncs++,liveRead:()=>null,queueReplicaAudit:()=>{},recordLimit:label=>events.push(label),
        errors:()=>({UNAVAILABLE:"worker error"}),
        async fetch(path,init){
          keys.push(init.headers["Idempotency-Key"]);
          const r=await worker.fetch(new Request(origin+path,{...init,headers:{
            ...init.headers,Origin:origin,cookie:"__Host-ne3xs="+who.token
          }}),{DB});
          if(loss==="requoted" && !cut && path==="/api/prompt"){
            assert.equal(r.status,409);
            return r;
          }
          assert.equal(r.status,200,path+":"+r.status);
          if(!cut)return r;
          await r.arrayBuffer();
          if(loss==="before-headers")throw TypeError("connection closed");
          if(loss==="invalid-json")return new Response('{"ok":');
          return new Response(new ReadableStream({start(c){c.error(TypeError("EOF"))}}));
        }
      });
    }
    async function retry(who,path,payload,explicitKey){
      const run=cut=>{
        const e=editor(who,cut);
        return explicitKey ? e.api(path,payload,explicitKey) : e.submitDraft(path,payload);
      };
      const n=keys.length;
      await assert.rejects(run(true));
      assert.equal(keys.length,n+1);
      assert.equal(events.at(-1),"http-"+loss);
      assert(!JSON.stringify([...store]).includes(payload.body||"never stored"));
      const result=await run(false);
      assert.equal(keys.length,n+2);
      assert.equal(keys[n],keys[n+1]);
      return result;
    }
    if(loss==="requoted"){
      await assert.rejects(editor(owner,true).submitDraft("prompt",question));
      assert.equal(q("select micro from emp_balance where account=?").get(owner.uid).micro,2000000);
      await assert.rejects(editor(owner,false).submitDraft("prompt",{...question,fee:0}),/受付済み/);
      assert.equal(syncs,1);
      assert.equal(keys[0],keys[1]);
      assert.equal(q("select count(*) n from prompts").get().n,1);
      assert.equal(q("select count(*) n from movements where kind='question'").get().n,1);
      assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n,0);
      return;
    }
    const {id:p}=await retry(owner,"prompt",question);
    const {id:r}=await retry(reader,"reply",{p,body:"ok",ask:0});
    assert.equal((await retry(owner,"viewed",{r},randomUUID())).awarded,1);
    await retry(owner,"tip",{r,amount:1},r);
    assert.equal(store.size,0);
    for(const name of ["prompts","responses"])assert.equal(q("select count(*) n from "+name).get().n,1);
    for(const kind of ["question","view_reward","tip"])
      assert.equal(q("select count(*) n from movements where kind=?").get(kind).n,1);
    assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n,0);
    assert.equal(q("select micro from emp_balance where account=?").get(owner.uid).micro,6000000);
    assert.equal(q("select micro from emp_balance where account=?").get(reader.uid).micro,2000000);
    assert.equal(q("select count(*) n from idempotency_keys").get().n,4);
    assert.equal(q("select sum(hits) n from request_meter").get().n,8);
  });
}

// Stub the upload store only. The built Worker owns the receipt and debit.
for(const scenario of ["reload","expired","uncommitted","changed"]){
  test("attachment retry after lost response: "+scenario,async t=>{
    const DB=migrateSQLite(database(null,checkpoint)), q=sql=>DB.raw.prepare(sql);
    t.after(()=>DB.raw.close());
    const uid=randomUUID(), session=randomUUID(), store=new Map(), requests=[], uploads=[];
    q("insert into users(id,created,age,mode,lang,seen) values(?,unixepoch()-700000,1,'ask','ja',unixepoch())").run(uid);
    q("insert into sessions values(?,?,unixepoch()+600)").run(createHash("sha256").update(session).digest("hex"),uid);
    q("insert into movements values(?,'mint',?,15000000,'grant',null,null,unixepoch(),null)").run(randomUUID(),uid);
    const sessionStorage={
      setItem:(k,v)=>store.set(k,v),getItem:k=>store.get(k),removeItem:k=>store.delete(k)
    };
    let now=Date.now();
    async function send(parts=["left","side"],body=question.body,owner=uid){
      const bundles=new Map();
      const {submitDraft,draftHash}=runInNewContext(submit,{
        crypto,sessionStorage,TextEncoder,btoa,AbortSignal,Blob,scope:owner,data:{},mode:"ask",bundles,
        Date:{now:()=>now},revision:"",streamSocket:null,navigator:{onLine:true},t:x=>x,
        sync:()=>{},liveRead:()=>null,queueReplicaAudit:()=>{},recordLimit:()=>{},errors:()=>({}),
        async fetch(path,init){
          if(path==="/api/upload"){
            const token=randomUUID();
            uploads.push(token);
            q("insert into post_media values(?,?,null,null,'ii','fixture',unixepoch()+900)").run(token,owner);
            return Response.json({token,kinds:"ii"});
          }
          requests.push([init.headers["Idempotency-Key"],init.body]);
          if(scenario==="changed" || (scenario==="uncommitted" && requests.length===1))
            throw TypeError("connection interrupted before commit");
          const r=await worker.fetch(new Request(origin+path,{...init,headers:{
            ...init.headers,Origin:origin,cookie:"__Host-ne3xs="+session
          }}),{DB});
          if(requests.length===1){await r.arrayBuffer();throw TypeError("receipt lost")}
          return r;
        }
      });
      const attachment={clips:[]};
      for(const part of parts){
        const blob=new Blob([part]);
        attachment.clips.push({kind:"i",blob,digest:await draftHash(await blob.arrayBuffer())});
      }
      bundles.set("question",attachment);
      return submitDraft("prompt",{...question,body},attachment);
    }
    await assert.rejects(send(),/送信を確認/);
    assert.equal(store.size,1);
    assert.doesNotMatch(JSON.stringify([...store]),/receipt test|left|side/);
    if(scenario==="changed"){
      for(const args of [[["left","size"]],[["side","left"]],[undefined,"other"],[undefined,undefined,randomUUID()]])
        await assert.rejects(send(...args),/送信を確認/);
      assert.equal(new Set(requests.map(([key])=>key)).size,5);
      return;
    }
    const committed=scenario!=="uncommitted";
    const prompts=()=>q("select count(*) n from prompts").get().n;
    assert.equal(prompts(),Number(committed));
    if(scenario!=="reload"){
      now+=900000;
      q("update post_media set expires=unixepoch()-1 where post is null").run();
    }
    if(scenario==="expired")await assert.rejects(send(),e=>e.accepted && /受付済み/.test(e.message));
    else assert.ok((await send()).id);
    assert.equal(store.size,0);
    assert.equal(uploads.length,scenario==="reload"?1:2);
    assert.equal(requests[0][0],requests[1][0]);
    assert.equal(requests[0][1]===requests[1][1],scenario==="reload");
    assert.equal(prompts(),1);
    assert.equal(q("select count(*) n from post_media where post is not null").get().n,1);
    assert.equal(q("select micro from emp_balance where account=?").get(uid).micro,12000000);
    assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n,0);
    if(scenario==="reload"){
      assert.ok((await send()).id);
      assert.notEqual(requests[1][0],requests[2][0]);
      assert.equal(prompts(),2);
    }
  });
}
