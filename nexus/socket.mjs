// Connection-private fingerprints. Fast validation is only allowed against a
// matching acknowledged version, with a session and quota check on each tick.
const encode = new TextEncoder();
async function fingerprint(value) {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    encode.encode(JSON.stringify(value)),
  );
  return String.fromCharCode(...new Uint8Array(buf));
}
// Empty checkpoints do not need a per-socket Map or ordering arrays.
// Encoder state never mutates these containers.
const noRows=[],emptyOrder=[noRows,noRows],emptyHashes=new Map();
export function encoder(compact=false) {
  let previous,
    version = 0;
  return async function (snapshot, base, pressure) {
    if (pressure !== undefined) {
      if (!previous || base!==version || previous.hashes.size)
        throw Error("missing empty checkpoint");
      previous.meta=null;
      return {t:Date.now(),m:{pressure},v:++version,b:base};
    }
    const { serverTime, events, prompts, replies, ...meta } = snapshot;
    const rows = [...prompts, ...replies];
    // For large unchanged histories do one digest instead of hundreds.
    const signature =
      rows.length > 12 ? await fingerprint([meta, prompts, replies]) : null;
    if (
      signature &&
      signature === previous?.signature &&
      base === version &&
      !events.length
    )
      return serverTime;
    const hashes = await Promise.all(rows.map(fingerprint));
    const next = {
      signature,
      prompts: compact ? (prompts.length ? prompts : noRows) : null,
      local: meta.local,
      meta: await fingerprint(meta),
      hashes: rows.length ? new Map(rows.map((r, i) => [r.id, hashes[i]])) : emptyHashes,
      order: rows.length ? [prompts.map((p) => p.id), replies.map((r) => r.id)] : emptyOrder,
    };
    const old = previous;
    previous = next;
    if (!old || old.local !== meta.local || base !== version)
      return { v: ++version, full: snapshot };
    const patch = { t: serverTime };
    if (events.length) patch.e = events;
    if (old.meta !== next.meta) patch.m = meta;
    for (const [i, items] of [prompts, replies].entries()) {
      const before = old.order[i],
        indices = new Map(before.map((id, j) => [id, j]));
      const delta = items.map(r=>{
        const at=indices.get(r.id);
        if(at===undefined)return r;
        if(old.hashes.get(r.id)===next.hashes.get(r.id))return at;
        if(i || !compact)return r;
        const prev=old.prompts[at];
        const set=Object.fromEntries(Object.entries(r).filter(([k,v])=>prev[k]!==v));
        const unset=Object.keys(prev).filter(k=>!Object.hasOwn(r,k) || r[k]===undefined);
        return [at,set,unset];
      });
      if (items.length !== before.length || delta.some((v, j) => v !== j))
        patch[i ? "r" : "p"] = delta;
    }
    if (Object.keys(patch).length === 1) return serverTime;
    return { ...patch, v: ++version, b: base };
  };
}
import { measuredBudget as budget } from "./economy.mjs";
import { quietRead, watchQuiet } from "./quiet.mjs";
import { api } from "./api.mjs";
// Same authentication, revocation, visibility checks and rate limits as HTTPS.
// Only idempotent chat commands. Reuse the original cookie, origin and client IP.
export function command(origin, headers, path, payload, token, client) {
  if (
    !["prompt", "reply", "mode", "skip", "rate", "close", "viewed"].includes(path) ||
    client !== 1 ||
    headers.get("Origin") !== origin ||
    typeof payload !== "string" ||
    new TextEncoder().encode(payload).length > 180000 ||
    typeof token !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(token)
  )
    return null;
  const h = new Headers(headers);
  h.set("Content-Type", "application/json");
  h.set("Idempotency-Key", token);
  h.set("X-NE3XS-Client", "1");
  h.delete("Content-Length");
  return new Request(origin + "/api/" + path, {
    headers: h,
    method: "POST",
    body: payload,
  });
}
export function expandRead(route, waitFor) {
  if (Number.isSafeInteger(route) && route >= 0)
    return "sync/events?cursor=" + route;
  if (typeof route !== "string" || !/^[aw]\d{1,18}$/.test(route)) return route;
  if (route[0] === "w" && !waitFor) return null;
  return (
    "sync/events?cursor=" +
    route.slice(1) +
    (route[0] === "w" ? "&wait=" + waitFor : "&work=1")
  );
}
export async function socket(req, env) {
  // Keep only the origin in long-lived frame handlers, not the parsed
  // upgrade URL, query parameters or the original Request.
  const url = new URL(req.url);
  const origin = url.origin;
  if (
    typeof WebSocketPair === "undefined" ||
    req.method !== "GET" ||
    req.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
    req.headers.get("Origin") !== origin ||
    env.pressure >= 3
  )
    return new Response(null, { status: 403 });
  const headers = new Headers(req.headers);
  headers.delete("Upgrade");
  headers.delete("Connection");
  headers.delete("X-NE3XS-Revision");
  headers.set("X-NE3XS-Client", "1");
  if(url.searchParams.get("ui")==="simple")headers.set("X-NE3XS-UI","simple");
  // A long-lived connection must observe the same budget cutoff as HTTP.
  env = { ...env };
  if(!env.notices&&!env.feed&&!env.hub)env.feed=localHints(env.DB.routingScope??env.DB);
  let checked = Date.now();
  async function refreshPressure(db) {
    const date = new Date();
    const row = await db.prepare(
      "select hits from request_meter where month=?",
    )
      .bind(date.toISOString().slice(0, 7))
      .all();
    env.pressure = budget(
      row.results[0]?.hits ?? 0,
      row.meta?.size_after ?? 0,
      date,
    );
    checked = date.getTime();
  }
  const read = (path, stream, runtime = env) =>
    api(
      stream ? {url:origin+"/api/"+path,headers,method:"GET"} :
        new Request(origin + "/api/" + path, { headers }),
      stream ? { ...runtime, stream, socketFrame:true } : runtime,
    );
  let stream = {},
    sentVersion = 0;
  const check=await read("live/check",undefined,{
    ...env,meterInBatch:env.batchUpgrade||env.meterInBatch,
    onActor:id=>{env.socketActor=id}
  });
  if(check.status===403)return new Response(null,{status:403});
  if (!check.ok)
    return new Response(null, { status: 401 });
  if(env.batchUpgrade)env.pressure=(await check.json()).pressure;
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  // A successful authenticated read renews eligibility for unsolicited
  // answer bodies. An idle hub can still wake a reader with a data-free hint.
  let queued=false,unwatch,resend,closed=false, announced=false,pushUntil=0;
  if(env.hub){
    const cleanup=()=>{closed=true;unwatch?.();};
    server.addEventListener("close",cleanup);
    server.addEventListener("error",cleanup);
    env.watch=(user,sid)=>{
      if(closed||unwatch)return;
      let chain=Promise.resolve();
      const sent=new Map();
      let retries=0,serial=0;
      resend=(p,n)=>{
        const id=sent.get(p+":"+n);
        if(!id || ++retries>32)return server.send('["dirty"]');
        deliver(id,true);
      };
      const deliver=(id,retry=false)=>{
        chain=chain.then(async()=>{
          if(closed)return;
          if(id && env.hub.online && sid && Date.now()<pushUntil){
            if(Date.now()-checked>=60000)await refreshPressure(env.DB);
            if(closed)return;
            if(env.pressure>=3)return server.close(1000,"pause");
            const row=await env.DB.prepare(`
              select (select count(*) from responses x where x.p=r.p and x.rowid<=r.rowid) n,r.id,r.p,r.body,(select kinds from post_media where post=r.id and expires>unixepoch()) media,0 mine,
                exists(select 1 from movements m where m.p=r.p and m.r=r.id and m.src=p.u and m.kind='tip') tipped
              from responses r join prompts p on p.id=r.p
              join assignments a on a.p=r.p and a.u=r.u
              join sessions s on s.u=p.u join users v on v.id=s.u
              where r.id=? and p.u=? and s.id=? and s.expires>unixepoch() and v.active=1
              and p.kind='adaptive' and p.priority=0 and p.closed=0 and p.expires>unixepoch()
              and p.context='[]' and r.u<>p.u and r.body<>''
              and not exists(select 1 from follow_routes where child=p.id)
              and not exists(select 1 from blocks where (u=p.u and blocks.v=r.u) or (u=r.u and blocks.v=p.u))
            `).bind(id,user,sid).all();
            if(row.results.length && !closed){
              const r=row.results[0];
              r.ticket=++serial;
              sent.set(r.ticket+":"+r.n,r.id);
              if(sent.size>300)sent.delete(sent.keys().next().value);
              server.send(JSON.stringify(["answer",r]));
              if(!retry)server.send(JSON.stringify(["h",r.ticket,r.n]));
              return;
            }
          }
          if(!closed)server.send('["dirty"]');
        }).catch(()=>{try{if(!closed)server.send('["dirty"]')}catch{}});
      };
      unwatch=env.hub.watch(user,id=>deliver(id));
    };
  }
  const compact=url.searchParams.get('q')==='1';
  const v2 = compact && url.searchParams.get("probe")==="2";
  const probe = v2 || compact && url.searchParams.get("probe")==="1";
  let unprobe;
  const cancelProbe=()=>{unprobe?.();unprobe=null;};
  const subscribe=(key)=>{
    if(!probe || queued || closed || pending!==1)return;
    unprobe=watchQuiet(env,stream,checked,offset=>{
      if(closed||queued)return;
      if(!offset)queued=true;
      server.send(offset?JSON.stringify(["quiet",key,offset]):'["dirty"]');
    },v2);
  };
  const channel=env.notices ?? env.feed;
  let owner;
  if(!env.hub && channel?.subscribe){
    let release;
    const clear=()=>{cancelProbe();release?.();release=null;owner=null;queued=false};
    const dispose=()=>{closed=true;clear()};
    server.addEventListener("close",dispose);
    server.addEventListener("error",dispose);
    env.inbox=user=>{
      if(closed)return;
      if(owner===user)return;
      clear();
      if(!user)return;
      release=channel.subscribe(user,()=>{
        if(closed||queued)return;
        cancelProbe();
        queued=true;
        server.send(compact && env.notices ? '["dirty",1]' : '["dirty"]');
      },()=>{
        if(closed || owner!==user)return;
        clear();
        if(compact)server.send('["unsubscribed"]');
      });
      if(release){owner=user;if(!env.notices)server.send(channel.localHint?'["local"]':'["inbox"]')}
    };
  }
  // Each frame is still authenticated against the original session and
  // actor. Connection age alone must not force another metered upgrade.
  const diff = encoder(compact);
  let reading = false;
  let pending = 0;
  server.addEventListener("message", async ({ data }) => {
    let locked = false,
      counted = false,
      initial;
    try {
      if (
        typeof data !== "string" ||
        data.length > 190000 ||
        pending >= 2
      )
        return server.close(1000, "renew");
      const [key, route, base, token, clientFlag, known, revision] = JSON.parse(data);
      if(key==="gap" && resend && Number.isSafeInteger(route) && Number.isSafeInteger(base)){
        resend(route,base);return;
      }
      const path = expandRead(route, stream.waitFor);
      const write = token !== undefined && !(token===null && Array.isArray(known));
      const request = write
        ? command(origin, headers, path, base, token, clientFlag)
        : null;
      if (write && !request) return server.close(1008, "invalid");
      if (
        !Number.isSafeInteger(key) ||
        typeof path !== "string" ||
        (!write &&
          !/^(sync\/events\?cursor=\d{1,18}(?:(?:&wait=[a-f0-9-]{36}|&work=1)(?:&typing=[a-f0-9-]{36})?)?)$/.test(
            path,
          ))
      )
        return server.close(1008, "invalid");
      const incremental =
        Number.isSafeInteger(base) && base >= 0 && path.startsWith("sync/");
      if (incremental && reading) return server.close(1000, "renew");
      cancelProbe();
      if (incremental) locked = reading = true;
      pending++;
      counted = true;
      // Consume only the notification that predates this read. A commit
      // during authentication can be newer than the pending snapshot.
      const notified = queued;
      if (!write) queued = false;
      if(incremental && base>0 && base===sentVersion && !notified &&
         path==="sync/events?cursor=0" && env.feed?.localHint && !env.hub && !env.syncPool){
        const ack=await quietRead(env,stream,Date.now()-checked>=(v2 ? 30000 : probe ? 55000 : 60000),v2);
        if(ack){
          let message = Date.now();
          if(typeof ack==="object"){
            if(ack.checked<checked || env.pressure>=3)throw Error("stale budget sample");
            checked=ack.checked;
            env.pressure=ack.pressure;
            message=await diff(null,base,ack.pressure);
            sentVersion=message.v;
          }else if(typeof ack==="number")checked=Math.max(checked,ack);
          server.send(JSON.stringify([key,200,message]));
          subscribe(key);
          return;
        }
      }
      let runtime = notified && incremental && !write ? { ...env, notified:true } : env;
      if(Date.now()-checked>=60000){
        if(write){
          await refreshPressure(env.DB);
        }else{
          // Sample the meter inside the validated read instead of a separate round trip.
          runtime={...runtime,onSample:(level,at)=>{
            if(at>=checked){env.pressure=level;checked=at}
          }};
        }
      }
      if (incremental && base !== sentVersion) stream = {};
      // Between the first DB snapshot and env.inbox() a committed
      // invitation has no subscriber yet. Record a change only. Neither
      // presence nor a frame may be issued before the read authenticates.
      if (!write && !owner && !env.hub && env.socketActor && channel?.localHint)
        initial = channel.openingRead?.(env.socketActor);
      const response = request
        ? await api(request, runtime)
        : await read(path, incremental ? stream : undefined, incremental && base===0 && revision ? {...runtime,handoff:revision} : runtime);
      if (write && response.ok && (path === "reply" || path === "skip")) {
        stream.answered = path==="reply";
        stream.refill = true;
        stream.stamp = null;
      }
      const body = await response.json();
      const message =
        incremental && response.ok
          ? body.unchanged
            ? (base===0 ? {unchanged:true,serverTime:body.serverTime} : body.serverTime)
            : await diff(body, base)
          : body;
      if (incremental && response.ok && message.v) sentVersion = message.v;
      if(message?.full && Array.isArray(known) && known.length<=300){
        const ids=new Set(known);
        message.full.replies=message.full.replies.map(r=>ids.has(r.id)&&r.body?
          {...r,body:undefined,reuse:true}:r);
      }
      if(!write && response.ok && env.hub)pushUntil=Date.now()+1200000;
      server.send(JSON.stringify([key, response.status, message]));
      if (initial?.changed && response.ok && !queued && !closed &&
          owner && owner === env.socketActor) {
        queued = true;
        server.send(compact && env.notices ? '["dirty",1]' : '["dirty"]');
      }
      if (!write && response.ok && body.mode === "ask" && body.replies?.length &&
          channel?.localHint && channel.waiting) {
        for (const r of body.replies)
          if (!r.mine) channel.sentReply(env.socketActor, r.p);
      }
      if(incremental && !write && path==="sync/events?cursor=0" && response.ok)subscribe(key);
      if(unwatch && !announced && response.ok){
        announced=true;
        server.send(env.hub.online ? '["watch",1]' : '["watch"]');
      }
      if (response.status === 401 || response.status === 429 || env.pressure >= 3)
        server.close(1000, "pause");
    } catch {
      try {
        server.close(1011, "retry");
      } catch {}
    } finally {
      initial?.release();
      if (locked) reading = false;
      if (counted) pending--;
    }
  });
  return new Response(null, { status: 101, webSocket: client });
}

// Best-effort, isolate-local wakeups only. No data or authorization is cached.
const hintScopes=new WeakMap();
export function localHints(scope){
  if(hintScopes.has(scope))return hintScopes.get(scope);
  const listeners=new Map();
  // Shared only while the initial reads of this account are in flight.
  // Use a counter so a later tab does not inherit an earlier signal.
  const opening = new Map();
  function openingRead(id) {
    const entry = opening.get(id) ?? { count: 0, version: 0 };
    if (entry.count === 0) opening.set(id, entry);
    entry.count++;
    const before = entry.version;
    return {
      get changed() { return entry.version !== before; },
      release() {
        entry.count--;
        if (!entry.count) opening.delete(id);
      },
    };
  }
  function notify(id){
    const reading = opening.get(id);
    if (reading) reading.version++;
    // Resolve only the recipient's signal. Never perform socket I/O in
    // the sender's context. Multiple events before the next read coalesce.
    const entry = listeners.get(id);
    if (entry instanceof Set) {
      for (const signal of entry) signal.resolve();
    } else entry?.resolve();
  }
  // Only extra invitations under pressure can wait. Keep a bounded,
  // binding-local set of signals. No message body, session or socket enters
  // it. Resolve in the sender's context, resume in the original request.
  const waiting = new Map();
  function afterFirst(prompt, owner, user, position, defer) {
    if (waiting.size >= 256 && !waiting.has(prompt)) return false;
    const signals = waiting.get(prompt) ?? new Set();
    if (signals.size >= 2) return false;
    let timer, signal;
    function remove() {
      clearTimeout(timer);
      if (signals.delete(signal) && !signals.size) waiting.delete(prompt);
    }
    try {
      const ready = new Promise(resolve => {
        signal = { owner, resolve };
        signals.add(signal);
        waiting.set(prompt, signals);
        timer = setTimeout(resolve, 350 + 400 * position);
      });
      defer(ready.then(() => {
        if (!signals.has(signal)) return;
        remove();
        notify(user);
      }));
      return true;
    } catch {
      remove();
      return false;
    }
  }
  function sentReply(owner, prompt) {
    for (const signal of waiting.get(prompt) ?? [])
      if (signal.owner === owner) signal.resolve();
  }
  const feed={localHint:true,openingRead,afterFirst,sentReply,get waiting(){return waiting.size},get subscribers(){return listeners.size},notify,assigned:notify,subscribe(id,wake){
    // The usual case is one socket per account. Allocate a collection
    // only for overlapping tabs/devices, and collapse it on disconnect.
    let active=true;
    const signal={};
    const entry=listeners.get(id);
    if (entry instanceof Set) entry.add(signal);
    else listeners.set(id,entry ? new Set([entry,signal]) : signal);
    function wait(){
      new Promise(resolve=>{signal.resolve=resolve}).then(()=>{
        if(!active)return;
        try{wake();wait()}catch{release()}
      });
    }
    wait();
    function release(){
      if (!active) return;
      active=false;
      const current=listeners.get(id);
      if (current===signal) listeners.delete(id);
      else if (current instanceof Set && current.delete(signal) && current.size===1)
        listeners.set(id,current.values().next().value);
    }
    return release;
  }};
  hintScopes.set(scope,feed);
  return feed;
}
