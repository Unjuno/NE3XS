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
    $: () => ({}),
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
    "wss://example.test/api/live?q=1&ui=simple&probe=1",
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
  for (const offset of [5000, 5000.5, null, "8900", 20001]) {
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
