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
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Each request owns its timers and database operations. A timer registered
// by a different Worker request cannot keep this request alive. Only plain
// candidate data and the final plan are visible across contexts.
export async function enqueue(db,{promote,...row}){
 let group=buckets.get(db);
 if(!group || Date.now()>=group.cutoff){
   group={rows:[],cutoff:Date.now()+4};
   buckets.set(db,group);
 }
 const i=group.rows.push(row)-1;
 if(group.rows.length<64)await sleep(Math.max(0,group.cutoff-Date.now()));
 if(!group.plan){
   if(buckets.get(db)===group)buckets.delete(db);
   group.plan=automatic(group.rows);
 }
 const {picks,jump}=group.plan;
 if(jump && i===jump.to){
   // The winning bidder alone may perform its conditional, paid write.
   try{
     group.promoted=!!await promote(jump.id,group.rows[jump.from].question);
   } catch {
     group.promoted=false;
     console.warn("Priority not confirmed; retaining ordinary plan");
   }
 }else if(jump && i===jump.from){
   // A canceled bidder must not strand a normal offer. The ordinary
   // insertion also checks for a competing commit inside SQL.
   for(let attempt=0;group.promoted===undefined && attempt<40;attempt++)
     await sleep(Math.min(25,2+attempt*2));
   if(group.promoted)return [];
 }
 return picks[i];
}
