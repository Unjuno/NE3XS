// Ranked buckets, each with a rotating cursor. Each entry may speak several languages.
const parts=s=>[...new Set((s||"").toLowerCase().split(/[,、 ]+/).filter(Boolean))];
export function index(){
 const buckets=new Map(), keys=new Map();
 function remove(id){
   for(const key of keys.get(id)||[]){
     const b=buckets.get(key),i=b.pos.get(id),last=b.ids.pop();
     b.pos.delete(id);
     if(i<b.ids.length){b.ids[i]=last;b.pos.set(last,i)}
     if(!b.ids.length)buckets.delete(key);
   }
   keys.delete(id);
 }
 function put(id,p){
   remove(id);
   if(p.mode!=="answer" || !(p.cap>p.busy))return;
   const list=[];
   for(const lang of parts(p.lang))for(const tag of ["",...parts(p.tags)]){
     const k=JSON.stringify([lang,tag,Math.ceil(3*(p.cap-p.busy)/p.cap)]);
     let b=buckets.get(k);
     if(!b)buckets.set(k,b={ids:[],pos:new Map(),cursor:0});
     b.pos.set(id,b.ids.length);b.ids.push(id);list.push(k);
   }
   keys.set(id,list);
 }
 function pick(p,limit=16){
   const out=new Set();
   if(p.preferred && keys.has(p.preferred))out.add(p.preferred);
   for(const tags of [parts(p.tag),[""]])for(const tier of [3,2,1])for(const tag of tags){
     const b=buckets.get(JSON.stringify([p.lang,tag,tier]));
     if(!b)continue;
     for(let i=0;i<b.ids.length && out.size<limit;i++){
       const id=b.ids[b.cursor++%b.ids.length];
       if(id!==p.u)out.add(id);
     }
     if(out.size>=limit)return [...out];
   }
   return [...out];
 }
 let width=16,streak=0;
 function feedback(count){
   if(count<Math.min(4,keys.size)){
     width=Math.min(64,width*2);
     streak=0;
   }else if(++streak>=8){
     width=Math.max(16,width/2);
     streak=0;
   }
 }
 return {put,remove,pick,feedback,get width(){return width}};
}
