// Private relay; one single-use wait per authenticated session. Never stores answers.
export function recoveryFeed({limit=1024,ttl=12000,timeout=3000}={}) {
  const entries=new Map(), users=new Map();
  const listeners=new Map();
  let subscriptions=0;
  function remove(sid) {
    const e=entries.get(sid);
    if(!e)return;
    entries.delete(sid);
    clearTimeout(e.timer);
    const set=users.get(e.user);
    set.delete(sid);
    if(!set.size)users.delete(e.user);
    e.finish?.();
  }
  return {
    subscribe(user,listener){
      if(subscriptions>=limit)return;
      const set=listeners.get(user)||new Set();
      listeners.set(user,set);
      if(!set.has(listener)){set.add(listener);subscriptions++}
      return ()=>{
        if(!set.delete(listener))return;
        subscriptions--;
        if(!set.size)listeners.delete(user);
      };
    },
    assigned(user){
      for(const listener of listeners.get(user)||[]){
        try{listener()}catch{}
      }
    },
    arm(sid,user){
      remove(sid);
      if(entries.size>=limit)return;
      const ticket=crypto.randomUUID();
      if(!users.has(user))users.set(user,new Set());
      users.get(user).add(sid);
      entries.set(sid,{ticket,user,timer:setTimeout(()=>remove(sid),ttl)});
      return ticket;
    },
    notify(user){
      for(const id of users.get(user)||[])remove(id);
    },
    async wait(sid,ticket,signal){
      const e=entries.get(sid);
      // An intervening commit invalidates the ticket before the next wait.
      if(!e || e.ticket!==ticket || e.finish || signal.aborted)return;
      await new Promise(resolve=>{
        const done=()=>remove(sid);
        const timer=setTimeout(done,timeout);
        e.finish=()=>{
          clearTimeout(timer);
          signal.removeEventListener('abort',done);
          resolve();
        };
        signal.addEventListener('abort',done,{once:true});
      });
    }
  };
}
