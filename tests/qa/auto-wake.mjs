// Exercise the shipped socket handler and sync generation checks in a visible
// tab. No periodic loop, no simulated time advancement except for read limits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";

const src = readFileSync(
  process.argv[2] ?? new URL("../../nexus/ui.js", import.meta.url),
  "utf8",
);
function section(from, until) {
  const start = src.indexOf(from);
  const end = src.indexOf(until, start);
  assert(start >= 0 && end > start, from);
  return src.slice(start, end);
}
const transport =
  section("const errors = ()", "const btn =") +
  section("let syncGeneration =", "const promptBy =");
const noop = () => {};
function browser() {
  let now = 1_000_000;
  const frames = [],
    timers = new Map(),
    requests = [];
  class Socket extends EventTarget {
    readyState = 1;
    send(value) {
      frames.push(JSON.parse(value));
    }
    close() {
      this.readyState = 3;
    }
  }
  const data = {
    mode: "ask",
    local: "account",
    pressure: 0,
    prompts: [{ id: "p", mine: true, closed: false, expires: 1_900 }],
    replies: [],
    events: [],
  };
  const ctx = createContext({
    WebSocket: Socket,
    window: { WebSocket: Socket, addEventListener: noop },
    navigator: { onLine: true },
    document: new EventTarget(),
    location: { host: "example.test" },
    Date: { now: () => now },
    performance: { now: () => now },
    serverSeconds: () => now / 1000,
    setTimeout(fn, ms) {
      timers.set(fn, ms);
      return fn;
    },
    clearTimeout: (fn) => timers.delete(fn),
    async observedRequest(path) {
      requests.push(path);
      throw Error("no HTTP");
    },
    $: () => ({}),
    t: (s) => s,
    offersOn: () => false,
    promptBy: (id) => ctx.data.prompts.find((p) => p.id === id),
    arrivals: new Map(),
    archive: [],
    readReplies: new Set(),
    cache: async () => {},
    threadNotice: noop,
    recordLimit: noop,
    notice: noop,
    render: noop,
    updateRouteStatus: noop,
    data,
    mode: "ask",
    active: "p",
    scope: "account",
    cursor: 0,
    sideRoot: "",
    shortId: "",
    pausedReply: null,
    busy: false,
    offline: false,
    modeFlight: null,
  });
  const run = (code) => runInContext(code, ctx);
  run(transport);
  const s = run("liveRead(null); streamSocket");
  const push = (...frame) => s.onmessage({ data: JSON.stringify(frame) });
  const hint = () => push("dirty");
  const ack = async (n, reply = false) => {
    const replies = reply
      ? [{ id: "r", p: "p", body: "hello", mine: false }]
      : [];
    push(n, 200, { v: n, full: { ...data, replies, serverTime: now } });
    await turn();
    assert.equal(ctx.offline, false);
    assert.equal(requests.length, 0);
  };
  function deadline(ms) {
    assert.deepEqual([...timers.values()], [ms]);
    const [fn] = timers.keys();
    timers.delete(fn);
    now += ms;
    fn();
  }
  push("local");
  return { ctx, run, frames, requests, timers, s, hint, push, ack, deadline };
}

test("a dirty burst during a stale read wakes one immediate follow-up and installs the reply", async () => {
  const b = browser();
  void b.ctx.sync(true);
  for (let i = 0; i < 16; i++) b.hint();
  assert.equal(b.frames.length, 1);
  await b.ack(1);
  assert.deepEqual(b.frames, [
    [1, 0, 0],
    [2, 0, 1],
  ]);
  await b.ack(2, true);
  assert.equal(b.ctx.data.replies[0].body, "hello");
  assert.equal(b.timers.size, 0);
  assert.equal(b.frames.length, 2);
});

test("a read started after a hint during submission consumes it without another read", async () => {
  const b = browser();
  b.ctx.busy = true;
  b.hint();
  assert.equal(b.frames.length, 0);
  void b.ctx.sync(true);
  b.ctx.busy = false;
  await b.ack(1, true);
  assert.equal(b.timers.size, 0);
  assert.equal(b.frames.length, 1);
  assert.equal(b.ctx.data.replies.length, 1);
});

test("an interrupted read cannot consume a newer hint or cross socket ownership", async () => {
  const b = browser();
  b.hint();
  assert.equal(b.frames.length, 1);
  b.run("++syncGeneration; syncing=false");
  b.hint();
  await b.ack(1);
  assert.equal(b.frames.length, 2);
  b.hint();
  b.ctx.stopLive();
  await turn();
  b.hint();
  assert.equal(b.timers.size, 0);
  assert.equal(b.frames.length, 2);
  assert.equal(
    b.requests.length,
    1,
    "only the pending read has the ordinary fallback",
  );
});

test("a read already on the wire cannot lift a later tab limit; only one deadline wakes the reader", async () => {
  const b = browser();
  void b.ctx.sync(true);
  b.run("retryReadAt=Date.now()+2500");
  b.hint();
  await b.ack(1);
  b.hint();
  assert.equal(b.frames.length, 1);
  b.run("retryReadAt=Date.now()+3000");
  b.deadline(2500);
  assert.equal(b.frames.length, 1);
  b.deadline(500);
  assert.equal(b.frames.length, 2);
  await b.ack(2, true);
  assert.equal(b.timers.size, 0);
});

test("only a new direct reply flags a hidden tab, without a read or content leak", () => {
  const b = browser();
  b.ctx.document.hidden = true;
  b.ctx.document.title = "NE3XS";
  b.hint();
  b.ctx.readReplies.add("read");
  b.push("answer", { id: "read", p: "p" });
  b.push("answer", { id: "another", p: "unknown" });
  assert.equal(b.ctx.document.title, "NE3XS");
  for(let i=0;i<2;i++)b.push("answer", { id: "new", p:"p", body:"private" });
  assert.equal(b.ctx.document.title, "● NE3XS");
  assert.equal(b.frames.length, 0);
  assert.equal(b.requests.length, 0);
  assert.equal(b.ctx.data.replies.length, 0);
});

test("a hidden client's hint survives until the existing foreground sync", async () => {
  const b = browser();
  b.ctx.document.hidden = true;
  b.hint();
  assert.equal(b.frames.length, 0);
  assert.equal(b.timers.size, 0);
  b.ctx.document.hidden = false;
  const resuming = b.ctx.resumeConnection();
  b.hint();
  await b.ack(1);
  await resuming;
  assert.equal(b.frames.length, 2);
  await b.ack(2, true);
  assert.equal(b.timers.size, 0);
});

test("a failed read does not start an immediate retry loop or spend an HTTP request", async () => {
  const b = browser();
  b.hint();
  b.hint();
  b.push(1, 503, { error: "UNAVAILABLE" });
  await turn();
  assert.equal(b.frames.length, 1);
  assert.equal(b.ctx.offline, true);
  assert.equal(b.requests.length, 0);
  assert.equal(b.timers.size, 0);
});

test("while a draft is open, dirty wakes the existing reader without a batching timer", async () => {
  const b = browser();
  b.ctx.mode = b.ctx.data.mode = "answer";
  b.ctx.active = "";
  b.ctx.shortId = "p";
  b.ctx.shortText = { value: "" };
  b.hint();
  assert.equal(b.frames.length, 1);
  await b.ack(1);
  assert.equal(b.timers.size, 0);
});

test("hidden follower flags a peer reply only under the matching session and lease", () => {
  const b = browser();
  b.ctx.document.hidden = true;
  b.ctx.document.title = "NE3XS";
  b.ctx.data.tabScope = "current";
  b.ctx.crypto = crypto;
  b.ctx.navigator.locks = { request: () => Promise.resolve() };
  b.ctx.window.BroadcastChannel = b.ctx.BroadcastChannel = class {};
  b.ctx.localStorage = { getItem: () => JSON.stringify({id: "peer"}) };
  b.ctx.setInterval = () => {};
  b.run("joinGroup(scope)");
  const emit=(id,tabScope)=>b.run("group").channel.onmessage({data:{
    type:"changed",id,at:10,snapshot:{local:"account",tabScope,replies:[{id:"r",body:"private"}]}
  }});
  emit("old","current");
  emit("peer","other");
  assert.equal(b.ctx.document.title,"NE3XS");
  emit("peer","current");
  assert.equal(b.ctx.document.title,"● NE3XS");
  assert.equal(b.frames.length,0);
  assert.equal(b.requests.length,0);
});
