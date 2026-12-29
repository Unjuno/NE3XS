(async()=>{
const {chromium}=await import('playwright');
const fs=await import('node:fs');
const {default:assert}=await import('node:assert/strict');
const {execFileSync}=await import('node:child_process');
const {database}=await import(process.cwd()+'/tests/db.mjs');
const prior=process.argv.includes('--prior');
const initialSize=process.argv.includes('--large')?600:39;
const {replica}=await import(prior?'data:text/javascript;base64,'+execFileSync('git',['show','6937403:nexus/replica.mjs']).toString('base64'):process.cwd()+'/nexus/replica.mjs');
const db=database(),sql=(s,...a)=>db.prepare(s).bind(...a),one=(...a)=>sql(...a).first(),all=(...a)=>sql(...a).all().results;
let calls={},now=200000,uploads=[],pages={},ctx={},keys={};
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-gpu','--disable-background-networking']});
try{
const baselineMode=process.argv.includes('--baseline');
let sent=0,received=0,full=0,append=0;
const js=(prior?execFileSync('git',['show','6937403:nexus/ui.js'],{encoding:'utf8'}):baselineMode?execFileSync('git',['show','3ff8096:nexus/ui.js'],{encoding:'utf8'}):fs.readFileSync('nexus/ui.js','utf8')).split('// Consent is local')[1];const users=['a','b','c','d'];
for(const u of users){
sql('insert into users(id,created,age) values(?,1,1)',u).run();
sql("insert into movements values(?,'mint',?,20000000,'grant',null,null,1,null)",u,u).run();
if(process.argv.includes('--delta'))for(let i=1;i<initialSize;i++)
  sql("insert into movements values(?,'mint',?,?,'mine',null,?,?,null)",u+i,u,1000+i,u+i,i+1).run();
keys[u]=crypto.getRandomValues(new Uint8Array(32));
let c=ctx[u]=await browser.newContext({serviceWorkers:'block'}),p=pages[u]=await c.newPage();
await c.route('**/*',async r=>{
let url=r.request().url();
if(url==='http://localhost/')return r.fulfill({contentType:'text/html',body:'<main></main>'});
if(url!=='http://localhost/api/emp/replica')return r.abort();
calls[u]=(calls[u]||0)+1;const b=r.request().postDataJSON();assert.equal(b.account,u);
if(b.repair)uploads.push(u);
const result=await replica({u,b,now,sql,one,all,db,key:keys[u]});
for(const item of [result,...(result.copies||[])]){if(item.box)full++;if(item.append)append++}
sent+=r.request().postDataBuffer().length;
received+=Buffer.byteLength(JSON.stringify(result));
return r.fulfill({json:result});
});
await p.goto('http://localhost/');
await p.addScriptTag({content:'let scope="'+u+'",data=true,t=a=>a,notice=console.log;async function api(path,v){return (await fetch("/api/"+path,{method:"POST",body:JSON.stringify(v)})).json()}\nfunction replicaStore'+js.split('function replicaStore')[1]+'\nreplicaSettings(document.querySelector("main"),scope)'});
await p.locator('summary').click();await p.locator('button').first().click();await p.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('/3'));
}
const sync=u=>pages[u].evaluate(()=>replicaSync(scope,true)),get=u=>pages[u].evaluate(()=>replicaStore(scope)),del=u=>pages[u].evaluate(()=>replicaStore(scope,null)),bad=u=>pages[u].evaluate(async()=>{let v=await replicaStore(scope);v.box='00';await replicaStore(scope,v)});
for(let i=0;i<3;i++)for(let u of users)await sync(u);
let baseline=await get('a');console.log('initial',baseline.confirmed);
for(let u of users.slice(1))assert((await get(u)).copies.some(c=>c.box===baseline.box));
assert.equal(baseline.confirmed,3);
if(process.argv.includes('--delta')){
  const reset=()=>{sent=received=full=append=0};
  const report=name=>console.log({name,prior,sent,received,total:sent+received,full,append});
  reset();
  for(let i=0;i<2;i++)for(const u of users)await sync(u);
  report("unchanged x8");
  if(!prior)assert.equal(full+append,0);
  reset();
  sql("insert into movements values('new','mint','a',1000,'mine',null,'new',100,null)").run();
  for(const u of users)await sync(u);
  report("one new movement x4");
  if(!prior){assert.equal(append,4);assert.equal(full,0)}
  const updated=await get('a');
  assert.equal(updated.seq,initialSize+1);
  for(const u of users.slice(1))assert((await get(u)).copies.some(x=>x.box===updated.box));
  if(prior)return;
  reset();
  await bad('a');assert.match(await sync('a'),/修復/);assert.equal(full,1);
  assert.equal((await get('a')).box,updated.box);
  report('owner corruption x1');
  await del('a');sql("update emp_heads set box='00' where u='a'").run();
  assert.match(await sync('a'),/RELAY_DAMAGE/);
  await sync('b');await sync('a');
  assert.equal((await get('a')).box,updated.box);
  const key=await crypto.subtle.importKey('raw',keys.a,'AES-GCM',false,['decrypt']);
  const rows=[];
  for(const part of updated.box.split('.')){
    const v=Buffer.from(part,'hex');
    rows.push(...JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:v.subarray(0,12)},key,v.subarray(12)))));
  }
  const original=all("select id,kind,at,amount from movements where dst='a' order by rowid").map(x=>[x.id,x.kind,x.at,x.amount]);
  if(initialSize>95 && !prior){
    const prefix=rows.shift();
    const {chain}=await import(process.cwd()+'/nexus/replica.mjs');
    assert.equal(prefix.digest,await chain(original.slice(0,prefix.prefix)));
    assert.equal(prefix.prefix,initialSize-32);
    assert.deepEqual(rows,original.slice(prefix.prefix));
    console.log("verified prefix, tail, encrypted bytes",prefix.prefix,rows.length,updated.box.length);
  }else assert.deepEqual(rows,original);
  console.log("PASS recovered and decrypted");
  return;
}
if(process.argv.includes('--benchmark')){
  const total=()=>Object.values(calls).reduce((a,b)=>a+b,0);
  const initial=total();
  sent=received=0;
  for(const p of Object.values(pages))await p.evaluate(()=>{
    const start=Date.now();window.elapsed=0;Date.now=()=>start+window.elapsed;
  });
  async function tick(list=users){
    now+=2;
    await Promise.all(list.map(u=>pages[u].evaluate(()=>{
      window.elapsed+=2000;
      const schedule=window.setTimeout;
      let done;
      window.setTimeout=(fn,ms,...args)=>{
        if(ms!==300)return schedule(fn,ms,...args);
        let timer;
        done=new Promise((resolve,reject)=>{
          timer=schedule(()=>Promise.resolve(fn(...args)).then(resolve,reject),ms);
        });
        return timer;
      };
      try{queueReplicaAudit()}finally{window.setTimeout=schedule}
      return done;
    })));

    for(const u of list)await pages[u].waitForFunction(()=>!replicaBusy);
  }
  for(let i=0;i<16;i++)await tick();
  console.log({baselineMode,events:64,requests:total()-initial,sent,received,bytes:sent+received});
  assert.equal(total()-initial,baselineMode?64:8);
  if(baselineMode)return;
  const score=u=>pages[u].evaluate(()=>auditState(scope).score);
  for(const u of users)assert.equal(await score(u),0);
  const before=total();
  await ctx.d.setOffline(true);
  await pages.d.waitForFunction(()=>!navigator.onLine);
  await tick(['d']);
  assert.equal(total(),before);assert.equal(await score('d'),0);
  await ctx.d.setOffline(false);
  await pages.d.waitForFunction(()=>navigator.onLine && document.querySelector('[role=status]').textContent.includes('/3'));
  assert.equal(total(),before+1);assert.equal(await score('d'),0);
  console.log('PASS offline no traffic, reconnect once, score 0');
  for(const u of users){
    const original=await get(u),n=total();
    await bad(u);await tick([u]);
    assert.equal((await get(u)).box,original.box);
    assert.equal(total(),n+1);assert.equal(await score(u),2);
    await tick([u]);assert.equal(await score(u),1);
    await tick([u]);assert.equal(await score(u),0);
    await tick([u]);assert.equal(total(),n+3);
  }
  console.log('PASS 4/4 detected and repaired on first event, two focused checks, then quiet');
  await pages.b.evaluate(async()=>{let x=await replicaStore(scope);x.copies[0].box='00';await replicaStore(scope,x)});
  await tick(['b']);assert.equal(await score('b'),2);
  const cBox=(await get('c')).box;await del('c');await tick(['c']);assert.equal((await get('c')).box,cBox);
  await pages.a.evaluate(async()=>{let x=await replicaStore(scope);x.digest='00';await replicaStore(scope,x)});
  await tick(['a']);assert.equal(await score('a'),2);
  assert.equal((await get('a')).digest,'00');
  console.log('PASS peer damage, local deletion, conflicting digest held');
  return;
}
// Verify the open status panel ages out without a network request.
await pages.a.clock.install();
await pages.a.evaluate(()=>replicaSync(scope,true));
const beforeExpiry=calls.a;
assert.match(await pages.a.locator('[role=status]').innerText(),/3\/3/);
await pages.a.clock.fastForward(61000);
assert.match(await pages.a.locator('[role=status]').innerText(),/0\/3/);
assert.equal(calls.a,beforeExpiry);
console.log("PASS visible expiration without polling");

const expected=baseline.box;
const count=async n=>{
 const msg=await sync('a');
 console.log(msg);assert(msg.endsWith(n+'/3'));
};
const reconnect=async u=>{
 const before=calls[u];
 await ctx[u].setOffline(false);
 await pages[u].waitForFunction(()=>navigator.onLine);
 await pages[u].waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('/3'),null,{timeout:5000});
 assert(calls[u]>before);
};
const disconnect=async u=>{
 await ctx[u].setOffline(true);
 await pages[u].waitForFunction(()=>!navigator.onLine && document.querySelector('[role=status]').textContent.includes('オフライン'));
};
await pages.b.evaluate(async()=>{let v=await replicaStore(scope);for(let c of v.copies)c.box='00';await replicaStore(scope,v)});
await sync('b');await count(2);
await del('c');await sync('c');await count(1);
await sync('c');await sync('b');await count(3);
for(const u of ['b','c','d'])await disconnect(u);
now+=86401;
await count(0);
assert.equal(one("select count(*) n from emp_copies where owner='a'").n,3);
await bad('a');assert.match(await sync('a'),/修復/);assert.equal((await get('a')).box,expected);
for(const u of ['b','c','d']){
 await del('a');sql("update emp_heads set box='00' where u='a'").run();
 assert.match(await sync('a'),/RELAY_DAMAGE/);assert(!await get('a'));
 await reconnect(u);assert.equal(uploads.at(-1),u);
 await count(1);assert.equal((await get('a')).box,expected);
 await disconnect(u);now+=61;
}
await count(0);
await reconnect('b');await reconnect('c');await count(2);
await reconnect('d');await count(3);
await pages.a.evaluate(async()=>{let v=await replicaStore(scope);v.digest='00';await replicaStore(scope,v)});
assert.match(await sync('a'),/保留/);
assert.equal((await get('a')).digest,'00');
assert.equal(one("select count(*) n from users where active=1").n,4);
assert.equal(one("select available_micro_emp n from wallets where user_id='a'").n,20000000);
console.log('PASS online-triggered repairs',uploads,browser.version());
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
