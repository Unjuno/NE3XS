// One explicit owner per shared execution context (e.g. a persistent socket
// server). Never share a request-scoped database or an I/O promise across Workers.
export function syncPool(db, width=88, delay=4){
  if(!Number.isInteger(width)||width<2||width>92||!Number.isInteger(delay)||delay<0||delay>16)
    throw RangeError("sync pool bounds");
  const pending=new Map();
  async function flush(key,group){
    if(pending.get(key)!==group)return;
    pending.delete(key);
    clearTimeout(group.timer);
    try{
      const {query,args,entries}=group;
      // One bind per participant, leaving room for the fixed query arguments.
      const packed=Array.from(entries.values(),e=>JSON.stringify(e.input));
      const values=packed.map(()=>"(?)").join(",");
      const result=await db.prepare("with batch(value) as (values "+values+") "+query)
        .bind(...packed,...args).all();
      const byId=new Map();
      for(const row of result.results){
        const values=row.actor_data && JSON.parse(row.actor_data);
        const id=values ? values[0] : row.id;
        if(!entries.has(id)||byId.has(id))throw Error("unexpected sync result");
        byId.set(id,values ? {values} : row);
      }
      for(const [id,e] of entries){
        const row=byId.get(id);
        e.resolve({results:row?[row]:[],meta:result.meta});
      }
    }catch(err){
      // Never replay an ambiguous quota write.
      for(const e of group.entries.values())e.reject(err);
    }
  }
  let initializing,lastSweep=-1;
  return {
    db,
    initialize(start){
      return initializing??=start().finally(()=>{initializing=undefined});
    },
    // Only the elected request performs the database lease check. The lease
    // itself remains authoritative, including across other process owners.
    elect(now){
      if(now===lastSweep)return false;
      lastSweep=now;
      return true;
    },
    submit(query,args,id,input){
      const key=query+"\n"+JSON.stringify(args);
      let group=pending.get(key);
      // A second device must spend its own quota, in a separate statement.
      if(group?.entries.has(id)){void flush(key,group);group=null}
      if(!group){
        group={query,args,entries:new Map()};
        pending.set(key,group);
        group.timer=setTimeout(flush,delay,key,group);
      }
      return new Promise((resolve,reject)=>{
        group.entries.set(id,{input,resolve,reject});
        if(group.entries.size>=width)void flush(key,group);
      });
    }
  };
}
