const enc=new TextEncoder();
const object='private/schema30-v64.bin';
export async function snapshot(req,env){
 const headers={'Cache-Control':'no-store','Content-Type':'application/octet-stream'};
 const stop=status=>new Response(null,{status,headers});
 if(!env.SNAPSHOT_AUTH || req.headers.get('Authorization')!=='Bearer '+env.SNAPSHOT_AUTH)return stop(404);
 try{
 const bucket=env.BUCKET;
 if(req.method==='POST' && !await bucket.head(object)){
 const schema=(await env.DB.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'd1_*' ORDER BY rowid").all()).results;
 const tables=schema.filter(x=>x.type==='table');
 if(!tables.some(x=>x.name==='movements')||!tables.every(x=>/^\w+$/.test(x.name)))return stop(409);
 const reads=tables.map(t=>env.DB.prepare('SELECT '+(/without\s+rowid/i.test(t.sql)?'':'rowid AS __pos,')+'* FROM "'+t.name+'"'));
 const data=(await env.DB.batch(reads)).map(r=>r.results);
 const plain=enc.encode(JSON.stringify({schema,data},(_,v)=>{
 if(typeof v==='number'&&Number.isInteger(v)&&!Number.isSafeInteger(v))throw Error();
 return v;
 }));
 const key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(env.SNAPSHOT_KEY),c=>c.charCodeAt(0)),'AES-GCM',false,['encrypt']);
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(object)},key,plain));
 const out=new Uint8Array(cipher.length+12);out.set(iv);out.set(cipher,12);
 await bucket.put(object,out,{onlyIf:{etagDoesNotMatch:'*'}});
 }
 if(!['GET','POST'].includes(req.method))return stop(405);
 const file=await bucket.get(object);
 return file?new Response(file.body,{headers}):stop(404);
 }catch{return stop(503)}
}
