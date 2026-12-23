if(process.env.EDGE98) console.log=console.error;
import {randomUUID,createHash} from "node:crypto";
import {fixture} from './fixture85.mjs';
import {createServer} from 'node:https';
import {readFileSync} from 'node:fs';
import {WebSocket,WebSocketServer} from 'ws';
import {createInterface} from 'node:readline';
import {AsyncLocalStorage} from 'node:async_hooks';
const dir=process.env.LAB102 ? "../../"+process.env.LAB102+"/nexus/" : ({base:process.env.V96?'../../bench96':process.env.V95?'../../bench95':process.env.V94?'../../bench94':'../../bench93',old:'../../release',new:'..',fast:'../../bench92'})[process.argv[2]]+'/nexus/';
const {api}=await import(dir+'api.mjs'),{socket}=await import(dir+'socket.mjs');
const {db,mf}=await fixture(38,process.env.EDGE98?{script:readFileSync('../bench98/edge.js','utf8'),https:true,compatibilityDate:'2025-09-01',compatibilityFlags:['nodejs_compat'],durableObjects:{RELAY:'Relay'},bindings:{VARIANT:process.env.EDGE98}}:{}),ctx=new AsyncLocalStorage(),orig=new WeakMap();
let timings=[],rows=[],phase='setup',connections=0;
console.info=console.error;
function rec(obj){rows.push({stage:phase,path:ctx.getStore(),...obj})}
function log(r,q){if(process.env.V96)timings.push([Date.now(),q.startsWith("with batch")?(q.includes("update users")?"lease":"quota"):"other"]);rec({returned:r.results?.length,q:q.replace(/\s+/g,' ').trim(),read:r.meta.rows_read,write:r.meta.rows_written});return r}
function wrap(s,q){
 const w={bind:(...a)=>wrap(s.bind(...a),q),all:async()=>log(await s.all(),q),run:async()=>log(await s.run(),q),first:async k=>{const r=(await w.all()).results[0];return k===undefined?r??null:r?.[k]??null}};
 orig.set(w,[s,q]);return w;
}
const DB={prepare:q=>wrap(db.prepare(q),q),batch:async a=>{const b=a.map(x=>orig.get(x));return(await db.batch(b.map(x=>x[0]))).map((r,i)=>log(r,b[i][1]))}};
for(const sql of readFileSync('drizzle/0039_market.sql','utf8').split('--> statement-breakpoint'))await db.prepare(sql.trim()).run();
for(const sql of readFileSync('drizzle/0040_receipts.sql','utf8').split('--> statement-breakpoint'))await db.prepare(sql.trim()).run();
for(const sql of readFileSync('drizzle/0041_incremental.sql','utf8').split('--> statement-breakpoint'))await db.prepare(sql.trim()).run();
if((process.argv[2]==='new' || (process.argv[2]==='base' && (process.env.V94 || process.env.V95 || process.env.V96))) && !process.env.OLD_SCHEMA)
 for(const sql of readFileSync('drizzle/0042_compact.sql','utf8').split('--> statement-breakpoint'))await db.prepare(sql.trim()).run();
if((process.argv[2]==="new" && process.env.V95) || process.env.V96)
 for(const sql of readFileSync('drizzle/0043_feed.sql','utf8').split('--> statement-breakpoint'))await db.prepare(sql.trim()).run();
const syncPool=process.env.V96 && process.argv[2]==="new" && !process.env.NO_POOL ?
  (await import("../nexus/sync-pool.mjs")).syncPool(DB,Number(process.env.WIDTH||88),Number(process.env.DELAY||4)):undefined;
const peers=new Map();
const watchers=new Map();function notify(u){for(const f of watchers.get(u)??[])queueMicrotask(f)}
const notices={assigned:notify,notify,subscribe(u,f){if(!watchers.has(u))watchers.set(u,new Set());const s=watchers.get(u);s.add(f);queueMicrotask(f);return ()=>s.delete(f)}};
const server=createServer({key:readFileSync('../bench92/key'),cert:readFileSync('../bench92/crt')});
server.on('request',async(req,res)=>{
 if(req.url.startsWith('/api/sync/events?')){
  const result=await api(new Request('https://localhost'+req.url,{headers:req.headers}),{DB,notices,meterInBatch:true});
  res.writeHead(result.status,{'Content-Type':'application/json'});
  res.end(await result.text());return;
 }
 res.setHeader('content-type','text/html');res.end(readFileSync(new URL(dir+'index.html',import.meta.url),'utf8').replace('<body class="guest">',process.env.DESIGN90 && !req.headers.cookie?'<body class="guest" data-guest>':'<body class="guest">'))})
const wss=new WebSocketServer({noServer:true});
const Response0 = globalThis.Response;
globalThis.Response = class extends Response0 {
  constructor(body, opts) {
    if (opts?.status === 101) return opts;
    super(body, opts);
  }
};
globalThis.WebSocketPair = class {
  constructor() {
    this.client = {};
    this.server = {
      accept() {},
      addEventListener: (event, fn) => {
        this.client[event] = fn;
      },
      send: (data) => {
        const ws = this.client.ws;
        if (ws?.readyState === 1) {
          ws.send(data);
          const m=JSON.parse(data)[2];rec({down:Buffer.byteLength(data),frame:true,patch:m?.p?.some(Array.isArray)||false,full:!!m?.full});
        }
      },
      close: (...a) => this.client.ws?.close(...a),
    };
  }
};
const upgrade=process.env.WORKER97?(await import(process.env.LAB102 ? '../../'+process.env.LAB102+'/dist/server/index.js' : process.env.WORKER97==='base'?'../dist/server/base96.js':'../dist/server/index.js')).default.fetch:socket;
server.on('upgrade',(req,s,h)=>ctx.run('upgrade',async()=>{
 if(process.env.EDGE98){
   const edge=(await mf.ready).origin;
   const remote=new WebSocket(edge.replace("https:","wss:")+req.url,{origin:edge,headers:{cookie:req.headers.cookie},rejectUnauthorized:false});
   remote.on('error',()=>s.destroy());
   remote.on('open',()=>wss.handleUpgrade(req,s,h,ws=>{
     connections++;peers.set(req.headers["x-test-ip"],ws);
     ws.on('message',buf=>remote.send(buf.toString()));
     remote.on('message',buf=>ws.send(buf.toString()));
     ws.on('close',()=>remote.close());remote.on('close',()=>ws.close());
   }));
   return;
 }
 const r=await upgrade(new Request('https://'+req.headers.host+req.url,{headers:{...req.headers,'cf-connecting-ip':req.headers['x-test-ip']||'192.0.2.1'}}),process.env.WORKER97?{DB}:{DB,notices,syncPool});
 if(!r.webSocket){console.error('upgrade',r.status);return s.destroy()}
 wss.handleUpgrade(req,s,h,ws=>{
  connections++;peers.set(req.headers["x-test-ip"],ws);const c=r.webSocket;c.ws=ws;
  ws.on('message',buf=>{const data=buf.toString(),p=JSON.parse(data)[1];ctx.run('ws/'+(typeof p==='string'&&!p.startsWith('sync/')&&!/^[wa]\d/.test(p)?p:'sync'),()=>{rec({up:buf.length,frame:true,at:Date.now(),peer:req.headers['x-test-ip']});c.message({data})})});
  ws.on('close',()=>c.close?.({}));
 })
}));
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
const send=x=>process.stdout.write(JSON.stringify(x)+"\n");send(server.address().port);
for await(const line of createInterface({input:process.stdin})){
 if(line.startsWith("seed ")){
  const n=Number(line.slice(5)), tokens=[];
  if(!Number.isSafeInteger(n)||n<1||n>1000)throw Error('sample size');
  for(let i=0;i<n;i+=30){
   const batch=[];
   for(let j=i;j<Math.min(i+30,n);j++){
    const u=randomUUID(),token=randomUUID();tokens.push(token);
    batch.push(db.prepare("insert into users(id,created,age,mode,seen) values(?,unixepoch()-172800,1,?,unixepoch())").bind(u,'ask'),
      db.prepare("insert into sessions values(?,?,unixepoch()+600)").bind(createHash('sha256').update(token).digest('hex'),u));
    if(process.env.MIX96 && j%10===0)batch.push(db.prepare(
      "insert into movements values(?,'mint',?,1000000,'grant',null,null,unixepoch(),null)").bind(randomUUID(),u));
   }
   await db.batch(batch)
  }
  const origin='https://localhost:'+server.address().port;
  for(let i=0;i<n;i+=10)await Promise.all(tokens.slice(i,i+10).map((token,j)=>new Promise((ok,fail)=>{
    const timer=setTimeout(()=>fail(Error('background sync timeout')),10000);
    const ws=new WebSocket(origin.replace('https','wss')+'/api/live?q=1',{origin,rejectUnauthorized:false,
      headers:{cookie:'__Host-ne3xs='+token,'x-test-ip':'198.51.100.'+(i+j+1)}});
    ws.on('error',fail);
    ws.on('open',()=>ws.send(JSON.stringify([1,'sync/events?cursor=0',0])));
    ws.on('message',buf=>{const [id,status]=JSON.parse(buf.toString());if(id!==1)return;
      clearTimeout(timer);if(status===200)ok();else fail(Error('sync '+status))});
  })));
  send(true);continue;
 }
 if(line==="cost"){
  const q=rows.filter(r=>r.q);
  if(process.env.V96){
   for(const stage of ["quota","lease","other"]){
    const ts=timings.filter(t=>t[1]===stage).map(t=>t[0]);
    if(ts.length)console.error(stage,ts.length,ts[0]-timings[0][0],ts.at(-1)-timings[0][0]);
   }
   timings=[];
  }
  send({sql:q.length,reads:q.reduce((n,r)=>n+r.read,0),writes:q.reduce((n,r)=>n+r.write,0)});
  rows=[];continue;
 }
 if(line==="returning"){await db.prepare("insert into first_question select id from users").run();send(true);continue}
 if(line==='cutA'){peers.get('192.0.2.1').terminate();send(true);continue}
 if(line==='cut'){const w=peers.get('203.0.113.1');if(!w)throw Error('missing socket');w.terminate();send(true);continue}
 if(line==='start'){phase='queue';send(true);continue}
 if(line==='audit'){
  const rows=await db.prepare(`select (select count(*) from users) accounts,(select count(*) from responses) answers,
    (select sum(delta_micro_emp) from ledger_entries) net,(select sum(available_micro_emp) from wallets) wallets,
    (select min(available_micro_emp) from wallets) low,(select count(*) from movements where kind='view_reward') rewards,
    (select count(distinct r) from movements where kind='view_reward') unique_rewards,
    (select count(*) from responses r where not exists(select 1 from movements m where m.kind='view_reward' and m.r=r.id and m.dst=r.u and m.amount=1000000)) missing`).first();
  send(rows);continue;
 }
 if(line==='stats'){send({rows,connections,live:wss.clients.size});continue}
 const {url,method,headers,binary}=JSON.parse(line);
 await ctx.run(new URL(url).pathname,async()=>{
 const r=await (process.env.WORKER97?upgrade:api)(new Request(url,{method,headers,body:method==='POST'?Buffer.from(binary,'base64'):undefined}),process.env.WORKER97?{DB}:{DB,notices});
 const b=Buffer.from(await r.arrayBuffer());rec({up:Buffer.from(binary,'base64').length,down:b.length});
 send({status:r.status,headers:Object.fromEntries(r.headers),body:b.toString('base64'),stats:{}});
 })
}
for(const w of wss.clients)w.terminate();server.close();await mf.dispose();process.exit(0)
