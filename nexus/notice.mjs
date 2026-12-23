// Private namespace only. No public route accepts a recipient or a message.
export class Notice {
  constructor(ctx){this.ctx=ctx}
  fetch(req){
    if(req.method==='POST'){
      for(const ws of this.ctx.getWebSockets())try{ws.send('dirty')}catch{}
      return new Response(null,{status:204});
    }
    if(req.headers.get('Upgrade')!=='websocket')return new Response(null,{status:426});
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null,{status:101,webSocket:client});
  }
  webSocketMessage(ws){ws.close(1008,'receive only')}
  webSocketClose(ws){ws.close()}
}
export function notices(ns,ctx){
  if(!ns||!ctx)return;
  const target=u=>ns.get(ns.idFromName(u));
  const url='https://notice.internal/';
  function notify(u){
    ctx.waitUntil(target(u).fetch(url,{method:'POST'}).catch(()=>console.warn('notice unavailable')));
  }
  return {notify,assigned:notify,subscribe(u,fn,lost){
    let closed=false,ws;
    ctx.waitUntil(target(u).fetch(url,{headers:{Upgrade:'websocket'}}).then(res=>{
      ws=res.webSocket;
      const failed=()=>{if(!closed){closed=true;lost?.()}};
      ws.addEventListener('close',failed);
      ws.addEventListener('error',failed);
      ws.accept();
      if(closed)return ws.close();
      ws.addEventListener('message',()=>{if(!closed)fn()});
      fn(); // close the gap between initial snapshot and subscription
    }).catch(()=>{if(!closed)lost?.();console.warn('subscription unavailable')}));
    return ()=>{closed=true;ws?.close()};
  }};
}
