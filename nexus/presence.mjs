// A trusted coordinator receives membership from authenticated edge adapters only.
// Counts individual sockets, broadcasts only first join / last leave.
export function directory(){
  const edges=new Map(),members=new Map(),profiles=new Map();
  let sent=0;
  function attach(edge){
    const ids=new Map();
    const send=(kind,user,reply)=>{edge.postMessage({kind,user,reply,profile:profiles.get(user)});sent++};
    edges.set(edge,send);
    for(const user of members.keys())send("join",user);
    function receive({kind,id,user,profile,reply}){
      if(kind==="profile"){
        if(!members.get(user)?.has(edge))return;
        if(JSON.stringify(profile)===JSON.stringify(profiles.get(user)))return;
        profiles.set(user,profile);
        for(const notify of edges.values())notify("profile",user);
        return;
      }
      if(!edges.has(edge))return;
      if(kind==="change"){
        for(const target of members.get(user)?.keys()||[])edges.get(target)("change",user,reply);
        return;
      }
      if(kind==="join"){
        if(ids.has(id))return;
        ids.set(id,user);
        const routes=members.get(user)||new Map();
        routes.set(edge,(routes.get(edge)||0)+1);
        if(!members.has(user)){
          members.set(user,routes);
          for(const notify of edges.values())notify("join",user);
        }
      }else if(kind==="leave" && ids.get(id)===user){
        ids.delete(id);
        const routes=members.get(user),count=routes.get(edge);
        if(count>1)routes.set(edge,count-1);else routes.delete(edge);
        if(!routes.size){
          members.delete(user);profiles.delete(user);
          for(const notify of edges.values())notify("leave",user);
        }
      }
    }
    function close(){
      if(!edges.delete(edge))return;
      for(const user of ids.values()){
        const routes=members.get(user);
        if(!routes)continue;
        routes.delete(edge);
        if(!routes.size){
          members.delete(user);profiles.delete(user);
          for(const notify of edges.values())notify("leave",user);
        }
      }
      ids.clear();
    }
    return {receive,close};
  }
  return {attach,get size(){return members.size},get sent(){return sent}};
}
