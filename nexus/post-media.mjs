// A staged bundle is invisible until the same transaction as its post commits.
const cap=2*1024*1024, prefix="posts/v1/";
const ivBytes=12, tagBytes=16;
const bad=(message,status=400)=>{throw Object.assign(Error(message),{status})};
const packKey=(token,i)=>prefix+token+"/"+i;
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const aes=raw=>crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]);
const alg=(iv,name)=>({name:"AES-GCM",iv,additionalData:new TextEncoder().encode(name)});
function kind(b) {
  if(b[0]===255&&b[1]===216&&b[2]===255&&b.at(-2)===255&&b.at(-1)===217)return "i";
  if(b.length>=46){
    const d=new DataView(b.buffer,b.byteOffset,b.length);
    const word=i=>d.getUint32(i,true);
    if(word(0)===0x46464952&&word(4)===b.length-8&&word(8)===0x45564157&&
       word(12)===0x20746d66&&word(16)===16&&word(20)===65537&&word(24)===16000&&
       word(28)===32000&&word(32)===1048578&&word(36)===0x61746164&&
       word(40)===b.length-44&&b.length%2===0)return "a";
  }
  bad("MEDIA_FORMAT");
}
export async function stage({req,env,sql,u,now,pressure}){
  if(!env.BUCKET||pressure>=3)bad("MEDIA_UNAVAILABLE",503);
  const sizes=(req.headers.get("X-NE3XS-Parts")||"").split(",").map(Number);
  if(sizes.length>5||sizes.some(n=>!Number.isInteger(n)||n<16||n>cap))bad("MEDIA_LIMIT",413);
  const total=sizes.reduce((a,b)=>a+b,0);
  if(!req.body||req.headers.get("Content-Type")!=="application/octet-stream")bad("MEDIA_FORMAT");
  // Cap both declared and streamed lengths before writing anything to storage.
  // Reserve the IV and GCM tag in each slot. Once encrypted, overwrite
  // that slot with its original wire format instead of allocating another
  // bundle's worth of output. Do not allocate later slots for a short stream.
  const blobs=[], reader=req.body.getReader();
  let pos=0, slot=0, offset=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(pos+value.length>total)bad("MEDIA_LIMIT",413);
      for(let start=0;start<value.length;){
        const part=blobs[slot]??=new Uint8Array(sizes[slot]+ivBytes+tagBytes);
        const n=Math.min(sizes[slot]-offset,value.length-start);
        part.set(n===value.length?value:value.subarray(start,start+n),offset);
        start+=n;
        offset+=n;
        if(offset===sizes[slot]){slot++;offset=0;}
      }
      pos+=value.length;
    }
  }catch(error){
    // Stop reading an oversized or broken upload. Cancellation is best-effort:
    // a stalled sender must not keep the rejection or D1 request open.
    void reader.cancel().catch(()=>{});
    throw error;
  }finally{
    reader.releaseLock();
  }
  if(pos!==total)bad("MEDIA_FORMAT");
  const kinds=blobs.map((part,i)=>kind(part.subarray(0,sizes[i]))).join("");
  const token=crypto.randomUUID(),raw=crypto.getRandomValues(new Uint8Array(32));
  const key=await aes(raw);
  const allowed=await sql("insert into limits values(?,1,?) on conflict(k) do update set n=n+1 where n<30 returning n",
    "media:"+u+":"+Math.floor(now/86400),now+86400).first();
  if(!allowed)bad("MEDIA_QUOTA",429);
  const reserved=await sql("insert into post_media(token,u,kinds,secret,expires) select ?,?,?,?,? where exists(select 1 from users where id=? and active=1) returning token",
    token,u,kinds,btoa(String.fromCharCode(...raw)),now+900,u).first();
  if(!reserved)bad("LOGIN",401);
  try {
    for(let i=0;i<blobs.length;i++){
      const iv=crypto.getRandomValues(new Uint8Array(ivBytes)),name=packKey(token,i);
      const part=blobs[i];
      const sealed=await crypto.subtle.encrypt(alg(iv,name),key,part.subarray(0,sizes[i]));
      part.set(iv);part.set(new Uint8Array(sealed),ivBytes);
      await env.BUCKET.put(name,part);
      blobs[i]=null;
    }
    // Retirement can race the object writes, including the final put.
    // Probe the expiry index in the existing final check. A due sweep
    // still re-reads its own deletion list and handles cleanup failures.
    const valid=await sql(`select exists(select 1 from post_media where expires<=unixepoch()) cleanupDue
      from post_media where token=? and secret is not null and expires>unixepoch()`,token).first();
    if(!valid)bad("MEDIA_UNAVAILABLE",409);
    return {token,kinds,cleanupDue:valid.cleanupDue};
  } catch(error) {
    await Promise.allSettled([
      env.BUCKET.delete(blobs.map((_,i)=>packKey(token,i))),
      sql("update post_media set secret=null,expires=0 where token=? and p is null",token).run()
    ]);
    throw error;
  }
}
export async function readMedia({env,one,u,url}){
  const post=url.searchParams.get("post"),slot=url.searchParams.get("slot");
  if(!/^[0-4]$/.test(slot)||post?.length!==36)bad("NOT_FOUND",404);
  // A match grants access to the question only. A reply belongs to its pair.
  const row=await one(`select m.token,m.secret,m.kinds from post_media m
    join prompts p on p.id=m.p join users owner on owner.id=p.u and owner.active=1
    join users sender on sender.id=m.u and sender.active=1
    where m.post=?1 and m.secret is not null and m.expires>unixepoch() and p.expires>unixepoch()
    and not exists(select 1 from blocks where (u=?2 and v in(p.u,m.u)) or (v=?2 and u in(p.u,m.u)))
    and (p.u=?2 or (exists(select 1 from assignments where p=m.p and u=?2 and skip=0)
      and (m.post=m.p or m.u=?2)))`,post,u);
  if(!row?.kinds[slot])bad("NOT_FOUND",404);
  const name=packKey(row.token,slot),obj=await env.BUCKET.get(name);
  if(!obj)bad("NOT_FOUND",404);
  const buf=new Uint8Array(await obj.arrayBuffer());
  const plain=await crypto.subtle.decrypt(alg(buf.subarray(0,ivBytes),name),await aes(bytes(row.secret)),buf.subarray(ivBytes));
  return new Response(plain,{headers:{"Content-Type":row.kinds[slot]==="i"?"image/jpeg":"audio/wav","X-Content-Type-Options":"nosniff","Cache-Control":"no-store"}});
}
export async function sweepMedia({DB,BUCKET}){
  if(!BUCKET)return;
  const rows=(await DB.prepare("select token,kinds from post_media where expires<=unixepoch() order by expires limit 80").all()).results;
  if(!rows.length)return;
  await BUCKET.delete(rows.flatMap(r=>Array.from(r.kinds,(_,i)=>packKey(r.token,i))));
  await DB.prepare("delete from post_media where token in (select value from json_each(?)) and expires<=unixepoch()").bind(JSON.stringify(rows.map(r=>r.token))).run();
}
