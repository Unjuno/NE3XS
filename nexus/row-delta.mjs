// Only server-owned snapshots are eligible. No authorization is derived from a cursor.
export function changes(base,me,scope,now,content=false){
  if(!base || base.scope!==scope || now>=base.until || !me.sync_changes ||
     !Number.isSafeInteger(me.stream_rev) || me.stream_rev<base.rev)return null;
  const ps=new Set(),threads=new Set(),rs=new Set();
  let rev=base.rev;
  try{
    for(const [n,p,r,marker] of JSON.parse(me.sync_changes)){
      if(n<=rev)continue;
      if(n!==++rev || !p)return null;
      if(content && marker===1)continue;
      ps.add(p);
      // Assignment and new prompt events never transfer money themselves.
      // An accompanying movement has its own journal entry (including escrow).
      if(marker===3 || marker===2)continue;
      if(r)rs.add(r);else threads.add(p);
    }
  }catch{return null}
  return rev===me.stream_rev?{ps,threads,rs}:null;
}
export function merge(base,delta,prompts,replies){
  if(!delta)return {prompts,replies};
  const {ps,threads,rs}=delta;
  return {
    prompts:base.prompts.filter(p=>!ps.has(p.id)).concat(prompts)
      .sort((a,b)=>b._rank-a._rank||b.created-a.created||b._pos-a._pos).slice(0,40),
    replies:base.replies.filter(r=>!threads.has(r.p)&&!rs.has(r.id)).concat(replies)
      .sort((a,b)=>b._pos-a._pos).slice(0,300)
  };
}
export function snapshot(rows,scope,rev,now){
  if(rows.prompts.length>=40 || rows.replies.length>=300 ||
     rows.prompts.some(p=>p.opinion||p.dagRefs||p.expires<=now) ||
     JSON.stringify(rows).length>65536)return null;
  return {...rows,scope,rev,until:Math.min(now+30,...rows.prompts.map(p=>p.expires))};
}

// Recovery HTTP has no socket object. Only reuse an exact server-issued revision
// in this isolate. Eviction or a different isolate simply requires a full read.
const recent=new Map();
export function prior(sid,revision,now){
  for(const [id,e] of recent)if(e.until<=now)recent.delete(id);
  const e=recent.get(sid);
  return revision && e?.revision===revision ? e.rows : null;
}
export function retain(sid,revision,rows,now){
  recent.delete(sid);
  if(!rows)return;
  if(recent.size>=32)recent.delete(recent.keys().next().value);
  recent.set(sid,{revision,rows,until:now+8});
}
