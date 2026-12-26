// Integral capacity matching. Fixed windows bound recursion and memory.
export function plan(rows){
 const available=new Map(),picks=rows.map(()=>[]);
 for(const {edges} of rows) for(const c of edges)
   available.set(c.id,Math.min(available.get(c.id)??Infinity,Math.max(0,c.cap-c.busy)));
 const order=rows.map((_,i)=>i).sort((a,b)=>rows[b].priority-rows[a].priority);
 const offered=new Set();
 for(let round=0;round<3;round++){
   const used=new Map(),choice=new Map();
   // One visible inbox per person. First maximize distinct readers, then
   // use spare slots where the language/eligibility graph requires it.
   function augment(i,visited,distinct){
     for(const c of rows[i].edges){
       const id=c.id,owners=used.get(id)??[];
       if(distinct && (offered.has(id)||c.busy>0))continue;
       if(picks[i].includes(id)||!available.get(id)||visited.has(id))continue;
       visited.add(id);
       if(!owners.length || (!distinct && owners.length<available.get(id)))owners.push(i);
       else {
         const pos=owners.findIndex(old=>augment(old,visited,distinct));
         if(pos===-1)continue;
         owners[pos]=i;
       }
       used.set(id,owners);choice.set(i,id);return true;
     }
     return false;
   }
   for(const distinct of [true,false])for(const i of order){
     if(!choice.has(i) && rows[i].fan>round && picks[i].length===round)
       augment(i,new Set(),distinct);
   }
   for(const [i,id] of choice){offered.add(id);picks[i].push(id);available.set(id,available.get(id)-1)}
 }
 return picks;
}
// The ordinary allocation is computed first. Never bump a previous window.
export function automatic(rows,draw=()=>crypto.getRandomValues(new Uint8Array(1))[0]&63){
 const picks=plan(rows);
 const scarce=new Set();
 for(const [i,r] of rows.entries())if(!picks[i].length && r.edges.length)scarce.add(r.lang);
 if(!scarce.size)return {picks};
 for(const [i,r] of rows.entries())if(scarce.has(r.lang)&&picks[i].length>r.fan)picks[i].pop();
 // A single uniform ticket from 64, sampled AFTER fixing a window.
 // Empty positions and the first ordinary assignment cannot be displaced.
 // No retry or re-draw even if several boost requests compete.
 const j=draw();
 if(j>=rows.length || picks[j].length!==1)return {picks};
 const id=picks[j][0],lang=rows[j].lang;
 if(!rows.some((r,k)=>k<j&&r.lang===lang&&picks[k].length))return {picks};
 for(let i=j+1;i<rows.length;i++){
   const r=rows[i];
   if(r.lang===lang && r.extra && !picks[i].length && r.edges.some(c=>c.id===id))
     return {picks,jump:{from:j,to:i,id}};
 }
 return {picks};
}
const buckets=new WeakMap();
export function enqueue(db,row){
 return new Promise((resolve,reject)=>{
  let group=buckets.get(db);
  if(!group){
    group=[];buckets.set(db,group);
    setTimeout(()=>flush(db,group),4);
  }
  group.push({row,resolve,reject});
  if(group.length>=64)flush(db,group);
 });
}
async function flush(db,group){
 if(buckets.get(db)!==group)return;
 buckets.delete(db);
 try{
   const {picks,jump}=automatic(group.map(x=>x.row));
   if(jump){
     const {from,to,id}=jump;
     // No unrelated first offer should wait for the paid SQL round trip.
     group.forEach((item,i)=>{if(i!==from && i!==to)item.resolve(picks[i])});
     // Suppress the original offer only after a successful database commit.
     // The promoted offer itself was already inserted by promote().
     try{
       if(await group[to].row.promote(id,group[from].row.question))picks[from]=[];
     }catch{console.warn("Priority not confirmed; retaining ordinary plan")}
     group[from].resolve(picks[from]);
     group[to].resolve(picks[to]);
     return;
   }
   group.forEach((item,i)=>item.resolve(picks[i]));
 }catch(err){group.forEach(item=>item.reject(err))}
}
