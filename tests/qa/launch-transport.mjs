// node --test tests/qa/launch-transport.mjs
// Actual browser boot, sync, election and loop with fake timers and transport.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { setImmediate as turn } from "node:timers/promises";

const src = readFileSync(new URL("../../nexus/ui.js", import.meta.url), "utf8");
function section(from, until) {
  const start = src.indexOf(from),
    end = src.indexOf(until, start);
  assert(start >= 0 && end > start, from);
  return src.slice(start, end);
}
const boot = section(
  'if(document.body.hasAttribute("data-guest"))',
  "let quietSince",
);
const transport =
  section("const errors = ()", "const btn =") +
  section("let syncGeneration =", "const promptBy =") +
  section('window.addEventListener("offline", () => {', "// Consent is local") +
  section("let quietSince = 0;", "setTimeout(loop, 1500);");
const snapshot = (pressure = 0) => ({
  local: "account",
  tabScope: "session",
  mode: "answer",
  pressure,
  events: [],
  prompts: [],
  replies: [],
  revision: "initial",
});
const noop = () => {};
function browser({ guest = false, hidden = false, storage = new Map() } = {}) {
  const opened = [],
    requests = [],
    frames = [],
    timers = new Map(),
    events = {};
  let now = 1_000_000;
  class Socket extends EventTarget {
    readyState = 0;
    constructor(url) {
      super();
      this.url = url;
      opened.push(this);
    }
    open() {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    }
    send(value) {
      frames.push(JSON.parse(value));
    }
    respond(value = { v: 1, full: snapshot() }, status = 200) {
      this.onmessage({
        data: JSON.stringify([frames.at(-1)[0], status, value]),
      });
    }
    close() {
      this.readyState = 3;
    }
    fail() {
      this.close();
      this.onclose({ reason: "retry", code: 1011 });
      this.dispatchEvent(new Event("close"));
    }
  }
  class Channel {
    postMessage() {}
    close() {}
  }
  const ctx = createContext({
    window: {
      WebSocket: Socket,
      BroadcastChannel: Channel,
      addEventListener: (name, fn) => {
        events[name] = fn;
      },
    },
    WebSocket: Socket,
    BroadcastChannel: Channel,
    crypto,
    AbortSignal,
    navigator: {
      onLine: true,
      locks: { request: (_, fn) => Promise.resolve().then(fn) },
    },
    location: { host: "example.test" },
    document: Object.assign(new EventTarget(), {
      hidden,
      body: { hasAttribute: (name) => name === "data-guest" && guest },
    }),
    localStorage: {
      get length() {
        return storage.size;
      },
      key: (index) => [...storage.keys()][index],
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    setInterval: noop,
    clearInterval: noop,
    clearTimeout: (key) => timers.delete(key),
    setTimeout: (fn, ms) => {
      timers.set(fn, ms);
      return fn;
    },
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    performance: { now: () => now },
    serverSeconds: () => Math.floor(now / 1000),
    $: () => ({classList:{toggle(){}}}),
    t: (x) => x,
    render: noop,
    restoreText: noop,
    deepLink: noop,
    notice: noop,
    updateRouteStatus: noop,
    queueReplicaAudit: noop,
    recordLimit: noop,
    cache: async () => {},
    data: null,
    active: "",
    mode: "ask",
    scope: "",
    busy: false,
    offline: false,
    cursor: 0,
    sideRoot: "",
    shortId: "",
    draft: { value: "" },
    tips: new Set(),
    paying: new Set(),
    modeFlight: null,
    async observedRequest(path, init) {
      requests.push({ path, init });
      if (!ctx.navigator.onLine) throw Error("offline");
      return { ok: true, json: async () => snapshot() };
    },
  });
  const run = (text) => runInContext(text, ctx);
  run(transport);
  const tick = async () => {
    assert.equal(timers.size, 1);
    const [[fn, ms]] = timers;
    timers.delete(fn);
    now += ms;
    await fn();
    return ms;
  };
  return {
    run,
    boot: () => run(boot),
    tick,
    ctx,
    opened,
    requests,
    frames,
    timers,
    events,
  };
}

test("signed-in launch uses one socket read and preserves the decoded base", async () => {
  const b = browser(),
    ready = b.boot();
  assert.equal(
    b.opened[0].url,
    "wss://example.test/api/live?q=1&ui=simple&probe=2",
  );
  b.opened[0].open();
  await turn();
  assert.deepEqual(b.frames, [[1, 0, 0]]);
  b.opened[0].respond();
  await ready;
  assert.equal(b.ctx.data.local, "account");
  assert.equal(b.run("group.leader && revision"), "initial");
  assert.equal(b.opened.length, 1);
  assert.equal(b.requests.length, 0);
  assert.equal(b.timers.size, 0);
  const poll = b.ctx.sync(true);
  assert.deepEqual(b.frames[1], [2, 0, 1]);
  b.opened[0].respond(1_000_001);
  await poll;
  assert.equal(b.ctx.offline, false);
  assert.equal(b.requests.length, 0);
});

test("slow upgrade falls back in 180 ms and a late open never replays the read", async () => {
  const b = browser(),
    ready = b.boot();
  assert.equal(await b.tick(), 180);
  await ready;
  assert.equal(b.ctx.data.local, "account");
  assert.equal(b.requests[0].path, "sync/events?cursor=0");
  assert.equal(b.requests[0].init.headers["X-NE3XS-UI"], "simple");
  b.opened[0].open();
  await turn();
  assert.deepEqual(
    [b.opened.length, b.frames.length, b.requests.length],
    [1, 0, 1],
  );
});

test("close before or after opening, failed constructor and no WS each give one HTTPS snapshot", async () => {
  for (const failure of [
    "early",
    "pending",
    "constructor",
    "unsupported",
    "error",
  ]) {
    const b = browser();
    if (failure === "unsupported") b.ctx.window.WebSocket = null;
    if (failure === "constructor")
      b.ctx.WebSocket = class {
        constructor() {
          throw Error("blocked");
        }
      };
    const ready = b.boot();
    if (failure === "pending") {
      b.opened[0].open();
      await turn();
    }
    if (failure === "error") b.opened[0].dispatchEvent(new Event("error"));
    if (failure === "early" || failure === "pending") b.opened[0].fail();
    await ready;
    assert.equal(b.ctx.data?.local, "account", failure);
    assert.equal(b.requests.length, 1, failure);
    assert.equal(b.timers.size, 0, failure);
  }
});

test("live follower stays off WS, expired lease is eligible, simultaneous starters elect one owner", async () => {
  const key = "ne3xs-live:account",
    storage = new Map([
      [key, JSON.stringify({ id: "prior", until: 1_003_000 })],
    ]);
  const follower = browser({ storage });
  await follower.boot();
  assert.equal(follower.run("group.leader"), false);
  assert.deepEqual([follower.opened.length, follower.requests.length], [0, 1]);
  storage.set(key, JSON.stringify({ id: "old", until: 999_000 }));
  const a = browser({ storage }),
    b = browser({ storage });
  const ready = [a.boot(), b.boot()];
  a.opened[0].open();
  b.opened[0].open();
  await turn();
  a.opened[0].respond();
  b.opened[0].respond();
  await Promise.all(ready);
  assert.deepEqual([a, b].map((t) => t.run("group.leader")).sort(), [
    false,
    true,
  ]);
  for (const t of [a, b]) {
    assert.equal(t.ctx.data.local, "account");
    assert.equal(t.opened[0].readyState, t.run("group.leader") ? 1 : 3);
  }
});

test("guest does no I/O, hidden and post-login use HTTPS, starter skips read", async () => {
  const g = browser({ guest: true });
  await g.boot();
  assert.deepEqual([g.requests.length, g.opened.length], [0, 0]);
  await g.run("postLogin=true;sync(true)");
  assert.deepEqual([g.requests.length, g.frames.length], [1, 0]);
  const starter = browser({ guest: true });
  await starter.ctx.sync(true, snapshot());
  assert.equal(starter.requests.length, 0);
  assert.equal(starter.frames.length, 0);
  assert.equal(starter.ctx.data.local, "account");
  const hidden = browser({ hidden: true });
  await hidden.boot();
  assert.deepEqual([hidden.opened.length, hidden.requests.length], [0, 1]);
});

test("offline during startup closes pending socket; reconnect loads the first snapshot", async () => {
  const b = browser(),
    ready = b.boot();
  b.ctx.navigator.onLine = false;
  b.events.offline();
  assert.equal(b.opened[0].readyState, 3);
  await b.tick();
  await ready;
  assert.equal(b.ctx.offline, true);
  b.ctx.navigator.onLine = true;
  await b.events.online();
  assert.equal(b.ctx.data?.local, "account");
  assert.equal(b.ctx.offline, false);
});

function visible(b, value) {
  b.ctx.document.hidden = !value;
  b.ctx.document.dispatchEvent(new Event("visibilitychange"));
}

test("foreground and persisted page restores share one immediate sync, including a delayed election and stale tick", async () => {
  for (const path of ["visibility", "cache", "both", "freeze"]) {
    const b = browser();
    b.ctx.window.WebSocket = null;
    await b.ctx.sync(true, snapshot());
    await turn();
    if (path === "cache" || path === "both") b.events.pagehide({ persisted: true });
    if (path === "visibility" || path === "both") visible(b, false);
    if (path === "freeze") b.ctx.document.dispatchEvent(new Event("freeze"));
    await turn();
    assert.equal(b.requests.length, 0, path);
    // Deliberately hold the tab election past the HTTPS reply.
    const elections = [];
    b.ctx.navigator.locks.request = (_, fn) => new Promise(resolve => elections.push(() => resolve(fn())));
    if (path === "visibility" || path === "both") visible(b, true);
    if (path === "cache" || path === "both") b.events.pageshow({ persisted: true });
    if (path === "freeze") b.ctx.document.dispatchEvent(new Event("resume"));
    await turn();
    assert.equal(b.requests.length, 1, path);
    for (const grant of elections) grant();
    await turn();
    await b.ctx.loop();
    assert.equal(b.requests.length, 1, path);
    assert.equal(b.timers.size, 1, path);
  }
});

test("the elected tab restores its socket even if the foreground HTTPS result is unchanged", async () => {
  const b = browser();
  await b.ctx.sync(true, snapshot());
  await turn();
  assert.equal(b.opened.length, 1);
  visible(b,false);
  await turn();
  assert.equal(b.opened[0].readyState, 3);
  b.ctx.observedRequest = async () => {
    b.requests.push(true);
    return {ok:true, json:async()=>({unchanged:true})};
  };
  visible(b,true);
  await turn();
  assert.equal(b.opened.length, 2);
  b.opened[1].open();
  await turn();
  assert.equal(b.requests.length, 1);
  assert.equal(b.frames.length, 0);
});

test("a read started before hiding cannot satisfy the foreground refresh", async () => {
  const b = browser();
  b.ctx.window.WebSocket = null;
  await b.ctx.sync(true, snapshot());
  let complete;
  const requests = [];
  b.ctx.observedRequest = async () => {
    requests.push(true);
    if (requests.length === 1) await new Promise(resolve => { complete = resolve; });
    return {ok:true, json:async()=>({...snapshot(), revision:"rev-"+requests.length})};
  };
  const old = b.ctx.sync(true);
  await turn();
  visible(b, false);
  await turn();
  visible(b, true);
  await turn();
  assert.equal(requests.length, 1);
  complete();
  await old;
  await turn();
  assert.equal(b.run("revision"), "rev-2");
  assert.equal(requests.length, 2);
  assert.equal(b.timers.size, 0);
});

test("a busy foreground restore waits for the writer and consumes its refresh at most once", async () => {
  for (const refresh of [false, true]) {
    const b = browser();
    b.ctx.window.WebSocket = null;
    await b.ctx.sync(true, snapshot());
    b.ctx.busy = true;
    visible(b, false);
    await turn();
    visible(b, true);
    await turn();
    assert.equal(b.requests.length, 0);
    if (refresh) await b.ctx.sync(true);
    b.ctx.busy = false;
    b.ctx.drainNotice();
    await turn();
    assert.equal(b.requests.length, 1);
    assert.equal(b.timers.size, 0);
  }
});

test("foreground wake respects the read deadline, closed budget and signed-out state", async () => {
  for (const reason of ["guest", "budget", "deadline"]) {
    const b = browser({guest:reason==="guest"});
    b.ctx.window.WebSocket=null;
    if (reason!=="guest") await b.ctx.sync(true, snapshot(reason==="budget"?3:0));
    if (reason==="deadline") b.run("retryReadAt=Date.now()+5000");
    visible(b, false);
    await turn();
    visible(b, true);
    await turn();
    assert.equal(b.requests.length, 0, reason);
    if (reason==="deadline") {
      await b.ctx.loop();
      for (let i=0; i<5; i++) await b.tick();
      assert.equal(b.requests.length, 1);
    }
  }
});

test("server pauses and budget stops are respected; no HTTPS retry on read limit", async () => {
  const paused = browser();
  paused.run('deferLive("pause")');
  await paused.boot();
  assert.equal(paused.opened.length, 0);
  assert.equal(paused.requests.length, 1);
  for (const limited of [false, true]) {
    const b = browser(),
      ready = b.boot();
    b.opened[0].open();
    await turn();
    if (limited)
      b.opened[0].respond(
        { error: "RATE_LIMIT", limitReason: "read", retryMs: 5000 },
        429,
      );
    else b.opened[0].respond({ v: 1, full: snapshot(3) });
    await ready;
    assert.equal(b.requests.length, 0);
    if (limited) assert(b.run("retryReadAt-Date.now()") >= 5000);
    else assert.equal(b.opened[0].readyState, 3);
  }
});

test("pressure 1/2 keeps a 5s floor only for empty local responders; dirty wakes immediately", async () => {
  for (const pressure of [1, 2]) {
    const b = browser(),
      ready = b.boot();
    b.opened[0].open();
    await turn();
    b.opened[0].onmessage({ data: '["local"]' });
    b.opened[0].respond({ v: 1, full: snapshot(pressure) });
    await ready;
    const reads = [];
    b.ctx.sync = async () => {
      reads.push(b.run("Date.now()-streamSocket.checked"));
    };
    await b.ctx.loop();
    b.opened[0].onmessage({ data: '["dirty"]' });
    assert.deepEqual(reads, [0]);
    for (let i = 0; i < 10 && reads.length === 1; i++) await b.tick();
    assert.deepEqual(reads, [0, 5000]);
    for (const state of [
      'shortId="typing"',
      'active="thread"',
      'mode="ask";active="waiting"',
      "streamSocket.localHint=false",
    ]) {
      b.run(
        'mode="answer";shortId="";active="";streamSocket.checked=Date.now();' +
          state,
      );
      reads.length = 0;
      await b.ctx.loop();
      assert.deepEqual(reads, [0], state);
    }
  }
});

test("expired cookie on cached signed-in page reaches login without retrying or staying offline", async () => {
  const login = { error: "LOGIN" };
  for (const phase of ["upgrade", "read"]) {
    const b = browser();
    let renders = 0;
    b.ctx.render = () => {
      renders++;
    };
    b.ctx.observedRequest = async (path) => {
      b.requests.push({ path });
      return { ok: false, status: 401, json: async () => login };
    };
    const ready = b.boot();
    if (phase === "upgrade") b.opened[0].fail();
    else {
      b.opened[0].open();
      await turn();
      b.opened[0].respond(login, 401);
    }
    await ready;
    assert.equal(b.requests.length, phase === "upgrade" ? 1 : 0);
    assert.equal(b.ctx.data, null);
    assert.equal(b.ctx.offline, false);
    assert.equal(b.run("streamSocket"), null);
    assert.equal(b.timers.size, 0);
    assert.equal(renders, 2);
  }
});

test("a stalled or unusable first frame cannot suppress the initial snapshot", async () => {
  for (const failure of ["stalled", "unchanged", "delta"]) {
    const b = browser(),
      ready = b.boot();
    b.opened[0].open();
    await turn();
    if (failure === "stalled") assert.equal(await b.tick(), 6500);
    else
      b.opened[0].respond(
        failure === "delta" ? { v: 2, b: 1 } : { unchanged: true },
      );
    await ready;
    assert.equal(b.ctx.data?.local, "account");
    assert.equal(b.ctx.offline, false);
    assert.equal(b.requests.length, 1);
  }
});

test("view receipts reuse an open socket and retry a lost ACK over HTTPS with the same key", async () => {
  for (const loseAck of [false, true]) {
    const b = browser(),
      ready = b.boot(),
      socket = b.opened[0];
    socket.open();
    await turn();
    socket.respond();
    await ready;

    const receipt = { r: crypto.randomUUID(), also: [crypto.randomUUID()] };
    const key = crypto.randomUUID();
    const sent = b.ctx.api("viewed", receipt, key);
    assert.deepEqual(b.frames[1], [
      2,
      "viewed",
      JSON.stringify(receipt),
      key,
      1,
    ]);
    assert.equal(b.requests.length, 0);
    if (loseAck) socket.fail();
    else socket.respond({ ok: true });
    await sent;
    assert.equal(b.timers.size, 0);
    assert.equal(b.opened.length, 1);
    assert.equal(b.frames.length, 2);
    assert.equal(b.requests.length, Number(loseAck));
    if (loseAck) {
      const [{ path, init }] = b.requests;
      assert.equal(path, "viewed");
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Idempotency-Key"], key);
      assert.equal(init.body, b.frames[1][2]);
    }
  }
});

test("a view receipt alone never opens a socket or waits for a pending upgrade", async () => {
  for (const connecting of [false, true]) {
    const b = browser();
    b.ctx.data = snapshot();
    if (connecting) b.ctx.liveRead(null);
    const key = crypto.randomUUID();
    await b.ctx.api("viewed", { r: crypto.randomUUID() }, key);
    assert.equal(b.opened.length, Number(connecting));
    assert.equal(b.frames.length, 0);
    assert.equal(b.requests.length, 1);
    assert.equal(b.requests[0].init.headers["Idempotency-Key"], key);
    if (connecting) b.opened[0].open();
    await turn();
    assert.equal(b.frames.length, 0);
  }
});

async function localResponder(pressure = 1) {
  const b = browser(),
    ready = b.boot(),
    socket = b.opened[0];
  const push = (...frame) => socket.onmessage({ data: JSON.stringify(frame) });
  socket.open();
  await turn();
  push("local");
  socket.respond({ v: 1, full: snapshot(pressure) });
  await ready;
  return { b, socket, push, key: b.frames[0][0] };
}

test("a matching probe postpones only the empty poll, measured from the read start even on duplicate delivery", async () => {
  for (const pressure of [0, 1, 2]) {
    const { b, socket, push, key } = await localResponder(pressure);
    const reads = [];
    b.ctx.sync = async () => reads.push(b.run("Date.now()") - socket.checked);
    await b.ctx.loop();
    for (let i = 0; i < 8; i++) await b.tick();
    push("quiet", key, 8700);
    for (let i = 0; i < 8; i++) await b.tick();
    assert.deepEqual(reads, []);
    push("quiet", key, 8700);
    await b.tick();
    await b.tick();
    assert.deepEqual(reads, [8700]);
    assert.equal(socket.checked, 1_000_000);
    assert.equal(b.requests.length, 0);
  }
});

test("late or malformed proofs cannot override a new read, a write, a hidden tab or a stopped subscription", async () => {
  const { b, socket, push, key } = await localResponder();
  for (const offset of [5000, 5000.5, null, "8900", 28001]) {
    push("quiet", key, offset);
    assert.equal(socket.probeUntil, 0);
  }
  push("quiet", key, 8900);
  const poll = b.ctx.sync(true);
  const next = b.frames.at(-1)[0];
  assert.notEqual(next, key);
  socket.respond(1_000_001);
  await poll;
  push("quiet", key, 8900);
  assert.equal(socket.probeUntil, 0);
  push("quiet", next, 8900);
  assert.equal(socket.probeUntil, 1_008_900);
  const sent = b.ctx.api(
    "viewed",
    { r: crypto.randomUUID() },
    crypto.randomUUID(),
  );
  socket.respond({ ok: true });
  await sent;
  push("quiet", next, 8900);
  assert.equal(socket.probeUntil, 0);
  for (const action of ["hide", "unsubscribe"]) {
    const { b, socket, push, key } = await localResponder();
    push("quiet", key, 8900);
    if (action === "hide") {
      b.ctx.document.hidden = true;
      b.ctx.document.dispatchEvent(new Event("visibilitychange"));
    } else push("unsubscribed");
    push("quiet", key, 8900);
    push("quiet", 0, 8900);
    assert.equal(socket.probeUntil, 0, action);
  }
});

test("dirty wakes a covered reader immediately, and a waiting question never inherits coverage", async () => {
  for (const action of ["dirty", "waiting"]) {
    const { b, socket, push, key } = await localResponder();
    const reads = [];
    b.ctx.sync = async () => reads.push(b.run("Date.now()") - socket.checked);
    push("quiet", key, 8900);
    if (action === "dirty") {
      push("dirty");
      push("quiet", key, 8900);
      assert.equal(socket.probeUntil, 0);
    } else {
      b.run('mode="ask";active="thread";data.prompts=[{id:active,mine:true}]');
      await b.ctx.loop();
    }
    assert.deepEqual(reads, [0], action);
  }
});

// Exercise the shipped timer chain. The authenticated HTTP snapshot is
// already installed at t=0, only subsequent synchronization is counted.
async function fallbackTicks({pressure=0, random=0, prompt, ms=35000, socket=false}={}) {
  const b=browser(), starts=[];
  b.run("Math.random=()=>"+random);
  if (!socket) b.ctx.window.WebSocket=null;
  const info=snapshot(pressure);
  if(prompt) info.prompts=[{id:"q",expires:2000,...prompt}];
  await b.ctx.sync(true,info);
  b.ctx.observedRequest=async path=>{
    assert.equal(path,"sync/events?cursor=0");
    starts.push(b.run("Date.now()")-1_000_000);
    return {ok:true,json:async()=>({unchanged:true})};
  };
  await b.ctx.loop();
  while(b.run("Date.now()")-1_000_000 < ms) await b.tick();
  return {b, starts:starts.filter(x=>x<ms), all:starts};
}

test("empty HTTP fallback limits idle polls with jitter and preserves the first-answer cadence", async () => {
  for(const pressure of [0,1,2]){
    const entries=[];
    for(const random of [0,0.999]){
      const {starts}=await fallbackTicks({pressure,random,ms:120000});
      assert.deepEqual(starts.slice(0,4),[0,2200,4400,6600]);
      assert.equal(starts.filter(x=>x<35000).length,[10,9,7][pressure]);
      assert(starts.length<=[29,22,13][pressure]);
      const delays=starts.slice(6).map((t,i)=>t-starts[i+5]);
      const cap=[5000,7000,15000][pressure];
      assert(delays.length && delays.every(x=>x>=cap-500&&x<=cap),JSON.stringify(delays));
      entries.push(starts);
    }
    assert.notDeepEqual(...entries);
    for (const prompt of [{mine:true},{mine:false,kind:"follow"}]) {
      const {starts}=await fallbackTicks({pressure,prompt});
      assert.deepEqual(starts,Array.from({length:16},(_,i)=>2200*i));
    }
  }
});

test("a WebSocket opening during HTTP backoff wakes one poll without an extra HTTPS read",async()=>{
  const {b,all}=await fallbackTicks({ms:18000,socket:true});
  const old=all.length;
  assert.equal(b.opened.length,1);
  b.opened[0].open();
  const t=b.tick();
  await turn();
  assert.equal(b.frames.length,1);
  b.opened[0].respond();
  await t;
  assert.equal(all.length,old);
  assert.equal(b.timers.size,1);
});

test("HTTP backoff ends on an incoming quick offer and still respects the server read pause",async()=>{
  const {b,all}=await fallbackTicks({pressure:2,ms:16000});
  const before=all.length;
  b.ctx.shortId="incoming";
  b.ctx.shortText={value:""};
  b.run("retryReadAt=Date.now()+5400");
  const resume=b.run("retryReadAt")-1_000_000;
  for(let i=0;i<15 && all.length<before+2;i++) await b.tick();
  assert.deepEqual(all.slice(before),[resume,resume+2200]);
  assert.equal(b.timers.size,1);
});

test("losing a socket after sending preserves the original HTTP body and key for each interactive write",async()=>{
  for (const [path,body] of [
    ["mode",{mode:"answer",lang:["ja"],tags:""}],
    ["prompt",{body:"hello",fee:3,kind:"adaptive",context:[]}],
    ["reply",{p:crypto.randomUUID(),body:"received",ask:0}],
  ]){
    const b=browser(),ready=b.boot(),socket=b.opened[0];
    socket.open();
    await turn();
    socket.respond();
    await ready;
    const sent=b.ctx.api(path,body);
    const [,op,bytes,key]=b.frames[1];
    assert.equal(op,path);
    assert.equal(bytes,JSON.stringify(body));
    assert(key);
    socket.fail();
    await sent;
    assert.equal(b.requests.length,1);
    assert.equal(b.requests[0].path,path);
    assert.equal(b.requests[0].init.headers["Idempotency-Key"],key);
    assert.equal(b.requests[0].init.body,bytes);
  }
});

// The API may retain an assignment after the selection window closes. Use
// the real sync path so both the wait query and its cadence are exercised.
async function threadTicks({ mode="ask", active="q", prompts=[], archive=[], rtt=0, random=0 }) {
  const b=browser(), starts=[], waits=[];
  b.run("Math.random=()=>"+random);
  b.ctx.window.WebSocket=null;
  await b.ctx.sync(true,{...snapshot(), mode, prompts});
  Object.assign(b.ctx,{active,archive,offersOn:()=>true,writingHint:()=>""});
  b.ctx.observedRequest=async path=>{
    starts.push(b.run("Date.now()")-1_000_000);
    waits.push(new URLSearchParams(path.split("?")[1]).get("wait"));
    if(rtt){
      b.ctx.setTimeout(noop,rtt);
      await b.tick();
    }
    return {ok:true,json:async()=>({unchanged:true})};
  };
  await b.ctx.loop();
  while(b.run("Date.now()")-1_000_000 < 120000) await b.tick();
  assert.equal(b.ctx.offline,false);
  return {
    counts:[35000,120000].map(end=>starts.filter(x=>x<end).length),
    waits:new Set(waits),
  };
}

test("closed, expired and local-only history no longer request offers or a fast first reply",async()=>{
  const q={id:"q",mine:true,expires:1800};
  for(const rtt of [0,726]){
    for(const state of [
      {prompts:[{...q,closed:true}]},
      {prompts:[{...q,expires:1000}]},
      {archive:[q]},
    ]){
      const {counts,waits}=await threadTicks({...state,rtt});
      assert.deepEqual(counts,[7,rtt?21:24]);
      assert.deepEqual(waits,new Set([null]));
    }
    for(const prompts of [[],[q],[{...q,covered:true}],[{...q,closed:true},{...q,id:"other"}]]){
      const {counts,waits}=await threadTicks({prompts,rtt});
      assert.deepEqual(counts,[16,55]);
      assert.deepEqual(waits,new Set([prompts[0]?.closed?null:"q"]));
    }
  }
});

test("only fulfilled, unselectable assignments fall back to empty responder polling",async()=>{
  const offer={id:"q",mine:false,covered:true,expires:1800};
  for(const rtt of [0,726]){
    for(const random of [0,0.999]){
      const count=async fields=>(await threadTicks({
        mode:"answer",active:"",rtt,random,prompts:[{...offer,...fields}],
      })).counts;
      for(const fields of [{},{extraUntil:981}]){
        assert.deepEqual(await count(fields),[10,random?29:27]);
      }
      assert.deepEqual(await count({extraUntil:1011}),[13,random?32:30]);
      for(const fields of [{covered:false},{reward:1},{continuation:1},{extraUntil:1400},{opinion:2}]){
        assert.deepEqual(await count(fields),[16,55]);
      }
    }
  }
});

// The transport is real TCP over loopback, the retry clock is virtual.
// Closing before headers, truncating the body and ending a malformed JSON
// response must not advance the reader's acknowledged revision or cursor.
test("lost HTTP reads recover on the first-answer cadence, with one client and no speculative writes",async t=>{
  const {createServer}=await import("node:http");
  const full=JSON.stringify({unchanged:true,serverTime:1005000});
  const server=createServer((req,res)=>{
    if(req.url==="/headers")return req.socket.destroy();
    res.setHeader("Connection","close");
    res.setHeader("Content-Type","application/json");
    if(req.url==="/body")res.setHeader("Content-Length",String(full.length));
    res.end(req.url==="/ok"?full:full.slice(0,-4));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  for(const [kind,label] of [["headers","before-headers"],["body","body-lost"],["json","invalid-json"]]){
    for(const [pressure,pending] of [[0,true],[1,true],[0,false]]){
      const b=browser(), starts=[], log=[], seen=[];
      b.ctx.window.WebSocket=null;
      b.ctx.recordLimit=(k,v)=>log.push([k,v]);
      b.run(section("async function observedRequest","const $ ="));
      b.ctx.fetch=(path,init)=>{
        starts.push(b.run("Date.now()")-1_000_000);
        seen.push([path,init.method,init.headers["X-NE3XS-Revision"]]);
        return fetch("http://127.0.0.1:"+server.address().port+"/"+(starts.length<=3?kind:"ok"),init);
      };
      await b.ctx.sync(true,{...snapshot(pressure),mode:"ask",
        prompts:pending?[{id:"waiting",mine:true,expires:1800}]:[]});
      await b.ctx.loop();
      for(let i=0;i<22 && starts.length<4;i++)await b.tick();
      assert.equal(b.ctx.offline,false);
      assert.equal(b.timers.size,1);
      assert.deepEqual(seen,Array.from({length:4},()=>["/api/sync/events?cursor=0",undefined,"initial"]));
      assert.deepEqual(starts,pressure||!pending?[0,1500,4500,10500]:[0,1500,3700,5900]);
      assert.equal(log.filter(([k])=>k==="sync-"+label).length,3);
      assert(log.some(([k,v])=>k==="sync-restored" && v===3));
    }
  }
});

test("timeouts, rejected reads and persistent outages keep backoff and the server pause",async()=>{
  for(const kind of ["timeout","aborted","busy","pressure","loss"]){
    const b=browser(), starts=[], log=[];
    b.ctx.window.WebSocket=null;
    b.ctx.recordLimit=(k,v)=>log.push([k,v]);
    b.run(section("async function observedRequest","const $ ="));
    b.ctx.fetch=async()=>{
      starts.push(b.run("Date.now()")-1_000_000);
      if(kind==="timeout")throw new DOMException("timed out","TimeoutError");
      if(kind==="aborted")return {ok:true,status:200,json:async()=>{throw new DOMException("aborted","AbortError")}};
      if(kind==="busy")return Response.json({error:"QUEUE_SATURATED",limitReason:"read",retryMs:7100},{status:429});
      if(kind==="pressure")return new Response("{",{status:503});
      throw TypeError("connection lost");
    };
    await b.ctx.sync(true,{...snapshot(),mode:"ask",prompts:[{id:"waiting",mine:true,expires:1800}]});
    await b.ctx.loop();
    for(let i=0;i<55 && starts.length<5;i++)await b.tick();
    assert.equal(b.ctx.offline,true);
    assert.equal(b.timers.size,1);
    if(kind==="busy")assert(starts.length===5 && starts.slice(1).every((x,i)=>x-starts[i]>=7100));
    else assert.deepEqual(starts,kind==="loss"?[0,1500,3700,5900,17900]:[0,1500,4500,10500,22500]);
    if(kind==="aborted")assert(log.some(([k])=>k==="sync-body-abort"));
    if(kind==="timeout")assert(log.some(([k])=>k==="sync-timeout"));
  }
});

test("rolling free turn wakes a quiet reader once without granting credit from the clock", async () => {
  for (const scenario of ["quiet","under pressure","unchanged","hidden","read pause"]) {
    const b=browser(), starts=[];
    b.ctx.window.WebSocket=null;
    b.ctx.dialog={open:false};
    const before={...snapshot(scenario==="under pressure" ? 1 : 0),
      mode:"ask",fee:3,freeAt:1004,balance:1e6,dailyFree:false};
    await b.ctx.sync(true,before);
    b.ctx.observedRequest=async ()=>{
      starts.push(b.run("Date.now()"));
      const renew=starts.length===2 && scenario==="quiet";
      return {ok:true,json:async()=>renew ? {...before,fee:0,freeAt:0,dailyFree:true} : {unchanged:true}};
    };
    await b.ctx.loop();
    if(scenario==="hidden")b.ctx.document.hidden=true; // Test the read chain without the separate socket-close timer.
    if(scenario==="read pause")b.run("retryReadAt=1020000");
    while(b.run("Date.now()")<1012000)await b.tick();
    assert.deepEqual(starts,scenario==="quiet" || scenario==="unchanged" ? [1000000,1004000] : [1000000], scenario);
    assert.equal(b.ctx.data.dailyFree,scenario==="quiet");
    assert.equal(b.timers.size,1);
  }
});

test("70s no-WebSocket comparison separates an empty inbox from pending owner work",async()=>{
  for(const random of [0,.999]){
    const idle=await fallbackTicks({random,ms:70000});
    const pending=await fallbackTicks({random,ms:70000,prompt:{mine:true}});
    console.log("70s HTTP",random,idle.starts.length,pending.starts.length);
    assert.ok(idle.starts.length<=19);
    assert.equal(pending.starts.length,32);
  }
});

test("same-session idle quick composer follows the HTTP leader but real typing and lease loss read", async()=>{
  const key="ne3xs-live:account", storage=new Map([[key,JSON.stringify({id:"primary",until:1_003_000})]]);
  const b=browser({storage});
  await b.boot();
  b.ctx.shortId="offer";
  b.ctx.shortText={value:""};
  b.ctx.quickAt=1_000_000;
  b.ctx.writingHint=()=>"";
  b.run('revision="initial.123.proof";group.channel.onmessage({data:{type:"heartbeat",id:"primary",mode:"answer",active:"",revision:"initial"}})');
  const before=b.requests.length;
  await b.ctx.sync();
  assert.equal(b.requests.length,before);
  b.ctx.shortText.value="typing";
  await b.ctx.sync();
  assert.equal(b.requests.length,before+1);
  storage.delete(key);
  b.ctx.shortText.value="";
  await b.ctx.sync();
  assert.equal(b.requests.length,before+2);
});
