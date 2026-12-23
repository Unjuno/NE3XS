// Each append is a separate AES-GCM envelope. Legacy single envelopes remain valid.
async function delta(box,checksum,known){
  if(known?.digest===checksum)return {};
  const n=known?.size;
  if(n>0 && box[n]==="." && await digest(box.slice(0,n))===known.digest)
    return {append:box.slice(n)};
  return {box};
}
// D1 remains authoritative. Never accept a balance or transaction from a peer.
const enc=new TextEncoder();
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
export const digest=async s=>hex(await crypto.subtle.digest('SHA-256',enc.encode(s)));
export async function chain(rows,head){
  let h='NE3XS/EMP/v1';
  if(head && rows.length<head.seq) throw Error('LEDGER_GAP');
  for(let i=0;i<=rows.length;i++){
    if(head && i===head.seq && h!==head.digest) throw Error('LEDGER_GAP');
    if(i<rows.length) h=await digest(JSON.stringify([h,rows[i]]));
  }
  return h;
}
export async function seal(key,rows){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const k=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']);
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv},k,enc.encode(JSON.stringify(rows)));
  return hex(iv)+hex(bytes);
}
// Retain 32..95 recent entries after rollover. The sealed prefix is a
// commitment, not a backup of the discarded transactions.
async function compact(key,old,additions,expected){
  let h='NE3XS/EMP/v1',base=0;
  const rows=[];
  if(old){
    const k=await crypto.subtle.importKey("raw",key,"AES-GCM",false,["decrypt"]);
    for(const part of old.box.split(".")){
      const bytes=Uint8Array.from(part.match(/../g),v=>parseInt(v,16));
      const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(0,12)},k,bytes.slice(12));
      for(const item of JSON.parse(new TextDecoder().decode(clear))){
        if(item.prefix){base=item.prefix;h=item.digest}
        else rows.push(item);
      }
    }
    if(base+rows.length!==old.seq)throw Error("INVALID_PREFIX");
  }
  for(const row of additions)rows.push(row);
  const cut=rows.length-32;
  let prefix;
  for(let i=0;i<rows.length;i++){
    if(i===cut)prefix={prefix:base+cut,digest:h};
    h=await digest(JSON.stringify([h,rows[i]]));
  }
  if(!prefix || h!==expected)throw Error("INVALID_PREFIX");
  return seal(key,[prefix,...rows.slice(cut)]);
}
export async function replica({u,b,now,sql,one,all,db,key}){
  if(!b.enabled){
    await db.batch([sql('delete from emp_hosts where u=?',u),
      sql('delete from emp_copies where host=? or owner=?',u,u),
      sql('delete from emp_heads where u=?',u)]);
    return {off:true};
  }
  if(!b.join && !await one('select 1 from emp_hosts where u=?',u)) return {off:true};
  if(b.repair){
    const {slot,box}=b.repair;
    await sql(`update emp_heads set box=? where boxHash=? and u=(
      select owner from emp_copies where host=? and slot=?)`,box,await digest(box),u,slot).run();
  }
  const old=await one('select * from emp_heads where u=?',u);
  if(old && await digest(old.box)!==old.boxHash)return {warning:'RELAY_DAMAGE'};
  const full=!old || old.cursor_id==null || now-old.audited>=86400 || now<old.audited;
  let cursor=full?0:old.cursor_id, seq=full?0:old.seq;
  let h=full?'NE3XS/EMP/v1':old.digest, raw=full?'NE3XS/raw/v1':old.raw_hash;
  const migrating=old?.cursor_id==null;
  const archive=[], additions=[];
  // Both indexes end in implicit rowid. Keep the original row order.
  const pageSize=256;
  const end=(await one('select max(rowid) last from movements')).last??0;
  if(old?.cursor_id>end)return {warning:'LEDGER_GAP'};
  const prefixOK=()=>!old || seq!==old.seq ||
    (h===old.digest && (migrating || (cursor===old.cursor_id && raw===old.raw_hash)));
  if(!prefixOK())return {warning:'LEDGER_GAP'};
  while(cursor<end){
    const page=await all(`select rowid as pos,* from movements indexed by emp_src_cursor
      where src=? and rowid>? and rowid<=? union all
      select rowid as pos,* from movements indexed by emp_dst_cursor
      where dst=? and rowid>? and rowid<=? order by pos limit 256`,u,cursor,end,u,cursor,end);
    for(const x of page){
      const row=[x.pos,x.id,x.src,x.dst,x.amount,x.kind,x.p,x.r,x.at,x.issuer];
      const view=[x.id,x.kind,x.at,x.dst===u?x.amount:-x.amount];
      cursor=x.pos;
      seq++;
      h=await digest(JSON.stringify([h,view]));
      raw=await digest(JSON.stringify([raw,row]));
      if(!prefixOK())return {warning:'LEDGER_GAP'};
      if(migrating || seq>old.seq)archive.push(row);
      if(!old || seq>old.seq)additions.push(view);
    }
    if(page.length<pageSize)break;
  }
  if(old && seq<old.seq)return {warning:'LEDGER_GAP'};
  if(!old || seq!==old.seq || full){
    const roll=seq>=96 && ((full && old?.box.length>24000) || Math.floor((seq-32)/64)>Math.floor(((old?.seq??0)-32)/64));
    const box=roll ? await compact(key,old,additions,h) : old && !additions.length ? old.box :
      (old?old.box+'.':'')+await seal(key,additions);
    if(box.length>1900000)return {warning:'STORAGE_LIMIT'};
    const writes=[sql(`insert into emp_heads(u,seq,digest,box,stamp,boxHash,cursor_id,raw_hash,audited)
      values(?,?,?,?,?,?,?,?,?) on conflict(u) do update set
      seq=excluded.seq,digest=excluded.digest,box=excluded.box,stamp=excluded.stamp,
      boxHash=excluded.boxHash,cursor_id=excluded.cursor_id,raw_hash=excluded.raw_hash,audited=excluded.audited
      where emp_heads.digest=? and emp_heads.seq=? and emp_heads.raw_hash is ?`,
      u,seq,h,box,now,await digest(box),cursor,raw,full?now:old.audited,
      old?.digest??'',old?.seq??-1,old?.raw_hash??null)];
    for(let i=0;i<archive.length;i+=pageSize){
      const chunk=archive.slice(i,i+pageSize);
      writes.push(sql(`insert into emp_segments select ?,?,? where changes()=1`,
        u,chunk.at(-1)[0],await seal(key,chunk)));
    }
    await db.batch(writes);
  }
  const head=await one('select * from emp_heads where u=?',u);
  if(!head || head.digest!==h)return {warning:'RETRY'};
  await db.batch([
    sql('insert into emp_hosts values(?,?) on conflict(u) do update set seen=excluded.seen',u,now),
    // A sync reports the entire local inventory. Missing or invalid copies lose their ACK.
    sql('update emp_copies set ack=null where host=? and ack is not null',u),
    sql(`insert into emp_copies(owner,host,slot)
       select ?,a.u,lower(hex(randomblob(16))) from emp_hosts a join users v on v.id=a.u
       where a.u<>? and a.seen>? and v.active=1 and v.created<?
       and not exists(select 1 from emp_copies where owner=? and host=a.u)
       and (select count(*) from emp_copies where host=a.u)<6
       order by case when a.seen>=? then 0
         when a.seen between ? and ? then 1 else 2 end, random() limit max(0,3-(select count(*) from emp_copies where owner=?))`,
       u,u,now-25*3600-1,now-86400,u,now-3600,now-25*3600,now-23*3600,u),
    ...b.checks.map(c=>sql(`update emp_copies set ack=? where host=? and slot=? and
      exists(select 1 from emp_heads where u=owner and boxHash=?)`,c.digest,u,c.slot,c.digest))
  ]);
  const copies=await all(`select slot,box,boxHash from emp_copies join emp_heads on u=owner where host=?`,u);
  const requests=[];
  for(const c of copies){
    if(await digest(c.box)!==c.boxHash){
      requests.push(c.slot);
      c.box=null;
    }
    delete c.boxHash;
  }
  const checksum=await digest(head.box);
  // No heartbeat. A recent ACK is not a claim of current connectivity.
  const recent=await all(`select h.seen from emp_copies c join emp_hosts h on h.u=c.host
    where c.owner=? and c.ack=? and h.seen>? and h.seen<=?`,u,checksum,now-60,now);
  const ttl=recent.map(r=>r.seen+60-now);
  if(checksum!==head.boxHash)return {warning:"RELAY_DAMAGE"};
  if(b.delta){
    const patches=[];
    for(const c of copies){
      if(!c.box)continue;
      const index=b.checks.findIndex(x=>x.slot===c.slot);
      const known=b.checks[index];
      const sum=await digest(c.box);
      if(known?.digest===sum) patches.push(index);
      else patches.push({slot:c.slot,checksum:sum,...await delta(c.box,sum,known)});
    }
    return {delta:true,requests,checksum,seq:head.seq,digest:h,
      ...await delta(head.box,checksum,b.own),copies:patches,confirmed:ttl.length,ttl};
  }
  return {requests,checksum,seq:head.seq,digest:h,box:head.box,copies,confirmed:ttl.length,ttl};
}
