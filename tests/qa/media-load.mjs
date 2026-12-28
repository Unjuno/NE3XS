// Build once, then: WORKER=1 node tests/qa/media-load.mjs [../baseline]
// Each variant gets a fresh local Miniflare D1 and R2. Timings include Node
// handlers, object transfer and D1, excluding fixture setup and network WAN.
import assert from "node:assert/strict";
import {createHash, randomUUID as uuid} from "node:crypto";
import {cpus} from "node:os";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {share} from "../../nexus/links.mjs";
import {measureBinding} from "../../nexus/diagnostic.mjs";
import {checkpoint, migrateD1} from "./schema.mjs";
import {workerFixture} from "./worker-fixture.mjs";

const jpeg=Buffer.from(share,"base64"); // project-owned image
function silence(seconds){
  const length=seconds*32000;
  const wav=Buffer.alloc(length+44);
  [0x46464952,length+36,0x45564157,0x20746d66,16,65537,16000,32000,1048578,0x61746164,length]
    .forEach((word,i)=>wav.writeUInt32LE(word,4*i));
  return wav;
}
const parts=[jpeg,silence(1),jpeg,silence(2),jpeg],payload=Buffer.concat(parts);
const declarations=parts.map(p=>p.length).join(",");
const origin="https://example.org";
const sha=b=>createHash("sha256").update(b instanceof ArrayBuffer?new Uint8Array(b):b).digest("hex");
const key=(token,slot)=>"posts/v1/"+token+"/"+slot;

function fragmented(){
  // Split a JPEG header, cross slot boundaries and finish on an isolated byte.
  return new ReadableStream({start(controller){
    let offset=0;
    for(const end of [1,2,jpeg.length-1,jpeg.length+1,payload.length-1,payload.length]){
      controller.enqueue(payload.subarray(offset,end));
      offset=end;
    }
    controller.close();
  }});
}
async function run(dir){
  const load=file=>import(pathToFileURL(resolve(dir,"nexus",file)));
  const {api}=await load("api.mjs");
  const {stage,sweepMedia}=await load("post-media.mjs");
  const {db,mf}=await workerFixture(checkpoint);
  try{
    await migrateD1(db);
    const bucket=await mf.getR2Bucket("BUCKET");
    const sql=(s,...args)=>db.prepare(s).bind(...args);
    const sessions=Array.from({length:4},()=>({user:uuid(),token:uuid()}));
    await db.batch(sessions.flatMap(({user,token},i)=>[
      sql("insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,?,unixepoch())",
        user,i===1||i===2?"answer":"ask"),
      sql("insert into sessions values(?,?,unixepoch()+600)",sha(token),user),
    ]));
    async function call(actor,path,body,sizes,storage=bucket){
      const meter=measureBinding(db,"http");
      const headers={Origin:origin,cookie:"__Host-ne3xs="+sessions[actor].token,
        "X-NE3XS-Client":"1","X-NE3XS-UI":"simple","Idempotency-Key":uuid(),
        "Content-Type":sizes?"application/octet-stream":"application/json"};
      if(sizes)headers["X-NE3XS-Parts"]=sizes;
      const req=new Request(origin+"/api/"+path,{headers,method:body?"POST":"GET",
        ...(body?{body:sizes?body:JSON.stringify(body),duplex:"half"}:{})});
      const start=performance.now();
      const res=await api(req,{DB:meter.DB,BUCKET:storage});
      return {res,stats:meter.report(),ms:performance.now()-start};
    }
    async function upload(actor,body=payload,sizes=declarations,storage){
      const {res,stats,ms}=await call(actor,"upload",body,sizes,storage);
      const data=await res.json();
      assert.equal(res.status,200,JSON.stringify(data));
      assert.deepEqual(Object.keys(data).sort(),["kinds","token"]);
      return {...data,stats,ms};
    }
    const read=async(actor,post,slot)=>(await call(actor,"files?post="+post+"&slot="+slot)).res;
    const verify=async(actor,post)=>{
      for(const [i,bytes] of parts.entries()){
        const response=await read(actor,post,i);
        assert.equal(response.status,200);
        assert.equal(response.headers.get("Content-Type"),i%2?"audio/wav":"image/jpeg");
        assert.equal(response.headers.get("Cache-Control"),"no-store");
        assert.equal(response.headers.get("X-Content-Type-Options"),"nosniff");
        assert.equal(sha(await response.arrayBuffer()),sha(bytes));
      }
    };

    const first=await upload(0,fragmented());
    assert.equal(first.kinds,"iaiai");
    assert.equal((await read(0,first.token,0)).status,404);
    const {ttl}=await sql("select expires-unixepoch() ttl from post_media where token=?",first.token).first();
    assert(ttl>0 && ttl<=900);
    for(const [i,bytes] of parts.entries()){
      const object=await bucket.get(key(first.token,i));
      assert.equal(object.size,bytes.length+28);
      assert.notEqual(sha(new Uint8Array(await object.arrayBuffer(),12,bytes.length)),sha(bytes));
    }
    const question=await call(0,"prompt",{body:"画像と音声です",lang:"ja",tag:"",kind:"adaptive",
      n:3,priority:0,fee:0,bounty:0,days:1,context:[],bundle:first.token});
    const prompt=await question.res.json();
    assert.equal(question.res.status,200,JSON.stringify(prompt));
    await verify(1,prompt.id);
    await verify(2,prompt.id);
    // Both revisions must read existing blobs in the same format on rollback.
    if(process.argv[2]){
      const other=dir==="."?process.argv[2]:".";
      const {readMedia}=await import(pathToFileURL(resolve(other,"nexus/post-media.mjs")));
      for(const [i,part] of parts.entries()){
        const response=await readMedia({env:{BUCKET:bucket},u:sessions[1].user,
          one:(...args)=>sql(...args).first(),url:new URL(origin+"/api/files?post="+prompt.id+"&slot="+i)});
        assert.equal(sha(await response.arrayBuffer()),sha(part));
      }
    }
    assert.equal((await read(3,prompt.id,0)).status,404);
    const second=await upload(1);
    const reply=await call(1,"reply",{p:prompt.id,body:"届きました",ask:0,bundle:second.token});
    const answer=await reply.res.json();
    assert.equal(reply.res.status,200,JSON.stringify(answer));
    await verify(0,answer.id);
    assert.equal((await read(2,answer.id,0)).status,404);
    const active=await db.prepare(`select count(*) n from post_media m join prompts p on p.id=m.p
      where m.expires<=p.expires and m.expires<=unixepoch()+86400`).first();
    assert.equal(active.n,2);

    // Same 5-part bundle through 3 waves of 4 simultaneous uploads.
    const runs=[];
    for(let i=0;i<3;i++)
      runs.push(...await Promise.all(Array.from({length:4},()=>upload(0))));
    assert(runs.every(x=>x.kinds==="iaiai" && x.stats.complete));
    const times=runs.map(x=>x.ms).sort((a,b)=>a-b);
    const statements=runs.map(x=>x.stats.statements);
    if(dir===".")assert(Math.max(...statements)<=4,"unnecessary D1 cleanup query");
    const summary={uploads:runs.length,parallel:4,bytesPerUpload:payload.length,
      statements:statements.reduce((a,b)=>a+b,0),d1Read:runs.reduce((a,x)=>a+x.stats.rowsRead,0),
      d1Written:runs.reduce((a,x)=>a+x.stats.rowsWritten,0),
      durationMs:{min:times[0],median:(times[5]+times[6])/2,max:times.at(-1)}};

    // Optional compiled Worker cross-check, outside the timed Node trials.
    if(dir==="." && process.env.WORKER==="1"){
      const headers={Origin:origin,cookie:"__Host-ne3xs="+sessions[0].token,"X-NE3XS-Client":"1"};
      const send=await mf.dispatchFetch(origin+"/api/upload",{method:"POST",headers:{
        ...headers,"Content-Type":"application/octet-stream","X-NE3XS-Parts":declarations
      },body:payload});
      const data=await send.json();
      assert.equal(send.status,200,JSON.stringify(data));
      assert.deepEqual(Object.keys(data).sort(),["kinds","token"]);
      assert.equal(data.kinds,"iaiai");
      const seen=JSON.parse(send.headers.get("x-lab-d1"));
      assert(seen.complete);
      summary.compiledChecks={uploadStatements:seen.statements,verifiedDownloads:0};
      for(const [i,part] of parts.entries()){
        const get=await mf.dispatchFetch(origin+"/api/files?post="+answer.id+"&slot="+i,{headers});
        assert.equal(get.status,200);
        assert.equal(sha(await get.arrayBuffer()),sha(part));
        summary.compiledChecks.verifiedDownloads++;
      }
      assert.equal((await db.prepare("select sum(hits) hits from request_meter").first()).hits,6);
    }

    // Five maximum-duration clips in one request.
    const long=silence(60);
    const large=await upload(1,Buffer.concat(Array(5).fill(long)),Array(5).fill(long.length).join(","));
    assert.equal(large.kinds,"aaaaa");
    const list=await bucket.list({prefix:"posts/v1/"+large.token+"/"});
    assert.equal(list.objects.length,5);
    assert(list.objects.every(o=>o.size===long.length+28));

    // Expiry rejects prior to object collection. A failed sweep is retried
    // by the next upload, while live slots are neither deleted nor exposed.
    await sql("update post_media set expires=unixepoch()-1 where post=?",prompt.id).run();
    assert.equal((await read(0,prompt.id,0)).status,404);
    let failedDeletes=0;
    const retry=await upload(3,jpeg,String(jpeg.length),{
      put:bucket.put.bind(bucket),async delete(){failedDeletes++;throw Error("fixture cleanup failure")},
    });
    assert.equal(failedDeletes,1);
    assert(await bucket.head(key(first.token,0)));
    await upload(3,jpeg,String(jpeg.length));
    assert.equal(await bucket.head(key(first.token,0)),null);
    assert.equal(await sql("select token from post_media where token=?",first.token).first(),null);
    assert(await bucket.head(key(retry.token,0)));
    await verify(0,answer.id);

    // A failed write of slot 2 cannot leave either an accessible key or
    // stored partial bundle. Exercise retirement during the last write too.
    for(const retire of [false,true]){
      let token;
      const BUCKET={delete:bucket.delete.bind(bucket),async put(name,bytes){
        token=name.split("/")[2];
        await bucket.put(name,bytes);
        if(!retire && name.endsWith("/1"))throw Error("fixture write failure");
        if(retire && name.endsWith("/4"))
          await sql("update post_media set secret=null,expires=0 where token=?",token).run();
      }};
      const req=new Request(origin,{method:"POST",body:payload,
        headers:{"Content-Type":"application/octet-stream","X-NE3XS-Parts":declarations}});
      await assert.rejects(stage({req,env:{BUCKET},sql,u:sessions[3].user,now:Math.floor(Date.now()/1000),pressure:0}),
        retire?{message:"MEDIA_UNAVAILABLE",status:409}:{message:"fixture write failure"});
      assert(token);
      assert.equal((await bucket.list({prefix:"posts/v1/"+token+"/"})).objects.length,0);
      assert.deepEqual(await sql("select secret,expires from post_media where token=?",token).first(),
        {secret:null,expires:0});
    }
    // Exactly one of two simultaneous final-slot uploads is admitted.
    const now=Math.floor(Date.now()/1000),actor=sessions[2].user;
    const quotaKey="media:"+actor+":"+Math.floor(now/86400);
    await sql("insert into limits values(?,29,?)",quotaKey,now+86400).run();
    const lastSlot=()=>stage({env:{BUCKET:bucket},sql,u:actor,now,pressure:0,
      req:new Request(origin,{method:"POST",body:jpeg,headers:{
        "Content-Type":"application/octet-stream","X-NE3XS-Parts":String(jpeg.length)}})});
    const race=await Promise.allSettled([lastSlot(),lastSlot()]);
    assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
    const error=race.find(r=>r.status==="rejected").reason;
    assert.equal(error.message,"MEDIA_QUOTA");
    assert.equal(error.status,429);
    assert.equal((await sql("select n from limits where k=?",quotaKey).first()).n,30);
    await db.prepare("update post_media set expires=0").run();
    await sweepMedia({DB:db,BUCKET:bucket});
    assert.equal((await bucket.list()).objects.length,0);
    assert.equal((await db.prepare("select count(*) n from post_media").first()).n,0);
    return summary;
  }finally{await mf.dispose()}
}
const report={node:process.version,cpu:cpus()[0].model};
if(process.argv[2])report.baseline=await run(process.argv[2]);
report.candidate=await run(".");
console.log(JSON.stringify(report));
