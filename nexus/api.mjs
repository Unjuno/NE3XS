import {rememberQuiet,forgetQuiet,coveredEpochs,scheduleExtra} from "./quiet.mjs";
import {claimPriority} from "./extra-slot.mjs";
import {stage,readMedia,sweepMedia} from "./post-media.mjs";
import {changes as changedRows,merge as mergeRows,snapshot as rowSnapshot,prior,retain} from "./row-delta.mjs";
import {issue,resume} from "./handoff.mjs";
import {early,rankEarly} from "./early.mjs";
import {sampleSync} from "./sync-metrics.mjs";
import {local} from "./headroom.mjs";
import {enqueue} from "./window-match.mjs";
import {credit,creditBatch} from "./view-award.mjs";
// Alias material is initialized once per database. Reuse only within
// the same server-owned stream and session for at most 15 seconds.
// Do not attach secrets to serializable checkpoints or cache authorization.
const aliasesByStream=new WeakMap();
const markets=new Map(), sampling=new Map();
const QUESTION_EMP = 3;
import { replica } from "./replica.mjs";
import { measuredBudget as budget, meterStatement, meter } from "./economy.mjs";
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { z } from "zod";
import ip from "ipaddr.js";
const enc = new TextEncoder(),
  uuid = () => crypto.randomUUID(),
  movementId = () =>
    btoa(
      String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))),
    ).slice(0, 22),
  M = 1e6,
  day = 86400;
const octets = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);
function hex(b) {
  let out = "";
  for (const byte of new Uint8Array(b)) out += octets[byte];
  return out;
}
const hash = async (s) =>
  hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
// Only reuse a non-extractable key, never another request's in-flight I/O.
let lastRoutingKey;
async function routingKey(secret) {
  if (lastRoutingKey?.secret === secret) return lastRoutingKey.key;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  lastRoutingKey = { secret, key };
  return key;
}
export async function mac(secret, s) {
  const k=await routingKey(secret);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(s)));
}
export function tokens(s) {
  let n = 0;
  for (let c of s.replace(/\s/g, ""))
    n += /[぀-ヿ一-鿿가-힯　-〿＀-￯]/u.test(c) ? 8 : 3;
  return Math.min(4000, Math.max(1, Math.ceil(n / 12)));
}
export const reward = (t, q, d) =>
  q < 4
    ? 0
    : Math.min(
        50 * M,
        Math.floor((((5 * M + 8 * M * Math.log1p(t / 120)) * q) / 5) * d),
      );
export const demand = (p, s) => Math.min(2, 0.5 + (0.5 * p) / Math.max(1, s));
const fail = (error, status = 400, limitReason) => {
  throw Object.assign(new Error(error), { status, limitReason });
};
const json = (data, status = 200, cookie) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Poll-Interval-Ms": "5000",
      ...(cookie ? { "Set-Cookie": cookie } : {}),
    },
  });
const cookie = (v, age = 2592000) =>
  "__Host-ne3xs=" +
  v +
  "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=" +
  age;
const str = z.string().trim().min(1),
  id = z.string().uuid(),
  int = (a, b) => z.number().int().min(a).max(b),
  lang = str.regex(/^[a-z]{2,3}$/);
const schema = {
  options: {
    kind: z.enum(["signup", "login", "add", "remove", "erase"]),
    key: str.min(1).max(2048).optional(),
    age: z.boolean(),
  },
  finish: {
    lang: lang.optional(),
    challenge: id,
    credential: z.record(z.string(), z.unknown()),
  },
  mode: {
    mode: z.enum(["ask", "answer", "idle"]),
    cap: int(1, 10).optional(),
    lang: z.array(lang).min(1).max(10),
    tags: z.string().max(128),
  },
  prompt: {
    bundle: id.optional(),
    boostFee: int(0,10).optional(),
    fee: int(0, 10).optional(),
    body: str.max(6000),
    context: z.array(str.max(6000)).max(128),
    ultra: z.literal(true).optional(),
    parent: id.optional(),
    follow: id.optional(),
    inherit: z.literal(true).optional(),
    plan: z
      .object({
        tier: int(0, 2),
        pins: z.array(int(0, 64)).max(64),
        price: int(0, 8),
      })
      .strict()
      .optional(),
    lang,
    tag: z.string().max(40),
    kind: z.enum(["adaptive", "unicast", "multicast", "broadcast"]),
    n: int(1, 30),
    priority: int(0, 2),
    goal: z.enum(["speed","more","metered"]).optional(),
    days: int(1, 7),
    bounty: int(0, 500),
    maxSpend: int(0, 1000000).optional(),
  },
  reply: { bundle: id.optional(), p: id, body: str.max(6000), ask: int(0, 200) },
  opinion: { p: id },
  skip: { p: id },
  close: { p: id },
  rate: { r: id, q: int(1, 5) },
  viewed: { r: id, also:z.array(id).min(1).max(11).optional() },
  tip: { r: id, amount: int(1, 200) },
  release: { r: id, amount: int(1, 500) },
  report: { p: id, r: id.optional(), reason: str.max(500) },
  block: { p: id, r: id.optional() },
  logout: {},
  "emp/replica": {
    account: z.string().length(64), enabled: z.boolean(), join:z.boolean(),
    delta:z.boolean().optional(),
    own:z.strictObject({seq:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),size:z.number().int().min(0).max(1900000),digest:z.string().length(64)}).optional(),
    repair:z.strictObject({slot:z.string().length(32),box:z.string().max(1900000).regex(/^[a-f0-9.]+$/)}).optional(),
    checks: z.array(z.strictObject({slot:z.string().length(32),size:z.number().int().min(0).max(1900000).optional(),digest:z.string().length(64)})).max(6),
  },
};
const parsers = new Map();
// Exponential race. Keep paid and rescue tiers ahead of ordinary work.
// Use low 32 bits so the SQLite adapter can also replay seeded trials.
export const waitRaceSQL = `-ln(((random() & 4294967295)+0.5)/4294967296.0) /
    ((1.0+min(1800,max(0,unixepoch()-prompts.created) +
      case prompts.priority when 2 then 300 when 1 then 120 else 0 end)/60.0)
     * case when exists(select 1 from wait_credit wc where wc.p=prompts.id)
       then 1.5 else 1.0 end)`;

// Boost prices remain 0/2/5 EMP. Only the purchased tier affects the draw.
export const unifiedRaceSQL = `-ln(((random() & 4294967295)+0.5)/4294967296.0) /
  ((1.0+min(1800,max(0,unixepoch()-prompts.created))/60.0)
   * case prompts.priority when 2 then 3.0 when 1 then 2.0 else 1.0 end
   * case when exists(select 1 from wait_credit wc where wc.p=prompts.id) then 1.5 else 1.0 end)`;
// The last weight applies from the third distinct respondent onward.
export const extraRaceSQL = `(${unifiedRaceSQL}) /
  case (select count(*) from (select distinct u from responses where p=prompts.id and u is not null limit 3))
    when 0 then 1.0 when 1 then 0.7 when 2 then 0.4 else 0.2 end`;

// Preserve old purchases. A new boost only multiplies the selected stage.
function stageDraw(sql, excluded) {
  return sql.replace("case prompts.priority", `case (case when exists(
    select 1 from boost_goal g where g.p=prompts.id and g.goal='${excluded}')
    then 0 else prompts.priority end)`);
}
export const firstDraw = stageDraw(unifiedRaceSQL,"more");
export const moreDraw = stageDraw(extraRaceSQL,"speed");
// Unit of account: one additional distinct respondent, independent of
// token count and language.
export const extraUnit=Object.freeze({price:M,share:800000,limit:5});
const paidExtras = "(select count(*) from movements where p=prompts.id and kind='utility' and r is not null)";
const funded = `(${paidExtras}<${extraUnit.limit} and (select available_micro_emp from wallets where user_id=prompts.u)>=${extraUnit.price})`;
const fundedDraw = moreDraw.replace("then 0 else prompts.priority",
  `or (exists(select 1 from metered_extra where p=prompts.id) and not ${funded}) then 0 else prompts.priority`);
export function allocation(free,waiting) {
  const first=Math.min(free,waiting);
  return {first,extra:free-first};
}

export function quote(b) {
  // Encode the joined context once, preserving UTF-8 byte thresholds.
  const bytes=b.context.length>64 ? 0 : b.context.length ? enc.encode(b.context.join("")).length : 0;
  return (
    (b.goal==="metered" ? 0 : [0, 2, 5][b.priority]) +
    (b.days - 1) * 2 +
    (b.kind === "broadcast"
      ? b.n > 15
        ? 20
        : 10
      : b.kind === "multicast"
        ? Math.max(0, b.n - 3)
        : 0) +
    (b.context.length > 64 || bytes > 65536
      ? 8
      : b.context.length > 32 || bytes > 32768
        ? 3
        : 0)
  );
}
function tokenize(text) {
  return text
    .toLowerCase()
    .split(/[,、 ]+/)
    .filter(Boolean);
}
export function affinity(history, tag, lang, brief, parts = tokenize) {
  const topics = new Set(parts(tag));
  let total = 0,
    count = 0;
  for (const [topic, language, short, skip, stars, shortReply] of history) {
    if (!skip && !stars) continue;
    const match = parts(topic).some((x) => topics.has(x));
    const weight =
      (match ? 0.55 : 0) +
      (lang === language ? 0.28 : 0) +
      (short === brief ? 0.1 : 0);
    const signal = stars ? Math.min(1, (stars - 2) / 3) : -1;
    total += weight * signal + (stars && shortReply === brief ? 0.07 : 0);
    count++;
  }
  return (0.28 * total) / (count + 3);
}
// Smoothed estimate of a prompt reply. Ignore still-live opportunities.
export function forecast(history, tag, brief, parts = tokenize) {
  let wins = 2,
    n = 4,
    quality = 0,
    specialty = "",
    best = 0;
  const topics = new Map(),
    wanted = new Set(parts(tag));
  for (const [topic, , short, skip, stars, , delay, age] of history) {
    if (!stars && !skip && age < 60) continue;
    const keys = parts(topic),
      same = keys.some((k) => wanted.has(k));
    const weight = (same ? 3 : 1) * (brief === short ? 1 : 0.65);
    n += weight;
    if (stars) {
      wins += weight * (delay <= 30 ? 1 : delay <= 60 ? 0.7 : 0.3);
      if (stars >= 4) {
        for (const key of new Set(keys)) {
          const value = (topics.get(key) || 0) + 1;
          topics.set(key, value);
          if (value > best) {
            best = value;
            specialty = key;
          }
        }
        if (same) quality++;
      }
    }
  }
  return {
    prob: wins / n,
    skill: quality / (3 + quality),
    specialty: best >= 2 ? specialty : "",
  };
}
export function answerGoal(free,waiting){
  if(waiting>=96 || free<=waiting)return 1;
  const spare=(free-waiting)/Math.max(1,waiting);
  return spare>=12?5:spare>=6?4:spare>=3?3:2;
}
export function width(count, prob, congested) {
  return congested || count < 5 ? 1 : count >= 12 && prob < 0.62 ? 3 : 2;
}
export function bonus(age) {
  return age >= 60 ? 2 : age >= 30 ? 1.5 : age >= 15 ? 1.2 : 1;
}
function overlap(tag, tags, parts=tokenize) {
  if (tag === tags) return /[^,、 ]/.test(tag) ? 1 : 0.5;
  const a=new Set(parts(tag));
  if(!a.size)return 0.5;
  const b=new Set(parts(tags));
  let shared=0;
  for(const value of a)if(b.has(value))shared++;
  return shared/(a.size+b.size-shared);
}
export function score(c, tag, parts=tokenize) {
  return (
    0.35 * overlap(tag, c.tags, parts) +
    (0.25 * (c.total + 17.5)) / (c.count + 5) / 5 +
    (0.2 * (c.answered + 1)) / (c.received + 2) +
    0.1 * (1 - c.busy / c.cap) +
    0.1 * Math.random()
  );
}
// Only the isolated live directory gets a cache. Current SQL values are
// authoritative even when a notification is missed or another worker wrote.
const byDirectory = new WeakMap();
export function predictionCache(limit=12000,stats) {
  const entries=new Map();
  return function predict(c,p,now,parts=tokenize) {
    let row=entries.get(c.id),h;
    if (!row || row.signals!==c.signals || row.total!==c.total ||
        row.count!==c.count || row.answered!==c.answered || row.received!==c.received ||
        now>=row.until || now<row.at) {
      h=c.signals?JSON.parse(c.signals):[];
      let until=now+300;
      for(const item of h){
        item[7]=now-item[7];
        if(item[7]<60)until=Math.min(until,now+60-item[7]);
      }
      row={signals:c.signals,total:c.total,count:c.count,answered:c.answered,
        received:c.received,at:now,until,values:new Map()};
      if(entries.size>=limit&&!entries.has(c.id))entries.delete(entries.keys().next().value);
      if(limit)entries.set(c.id,row);
    }
    const key=JSON.stringify([p.tag,p.lang,p.brief]);
    if(row.values.has(key))return row.values.get(key);
    if(stats)stats.misses++;
    if(!h){
      h=c.signals?JSON.parse(c.signals):[];
      for(const item of h)item[7]=now-item[7];
    }
    const value=h.length?{f:forecast(h,p.tag,p.brief,parts),
      affinity:affinity(h,p.tag,p.lang,p.brief,parts),early:early(h,c,p.tag,p.lang)}:{affinity:0};
    if(row.values.size>=4)row.values.delete(row.values.keys().next().value);
    row.values.set(key,value);
    return value;
  };
}
const localPredictions=predictionCache(1024);
function predictor(hub){
  if(!hub?.online)return localPredictions;
  if(!byDirectory.has(hub))byDirectory.set(hub,predictionCache());
  return byDirectory.get(hub);
}
// Overlapping requests on one isolate and binding can share authentication.
// A leader owns the timer and D1 transaction. Followers supply plain session
// digests and optionally a command key and parent ID. No request or D1
// objects cross contexts. Receipts and mutations stay per command.
// Concurrent request count alone misses a sustained stream of short reads.
// Under a cold HTTP burst, share optional second-wave discovery. The first
// inbox and every pending first delivery still take the ordinary route.
const coldBursts=new WeakMap();
function busyReads(scope, now, admitted){
  let rate=coldBursts.get(scope);
  if(!rate || rate.second!==now){
    rate={second:now,count:0,until:rate?.until??0};
    coldBursts.set(scope,rate);
  }
  rate.count+=admitted;
  if(rate.count>=256)rate.until=now+5;
  return now<rate.until;
}
function idleRespondent(user, now) {
  return user?.mode==="answer" && user.emptyKeys && !user.legacyQueue &&
    user.seen<=now-5 && !user.routed;
}
// Concurrent local sockets need the same market snapshot, after their
// presence writes. Only plain lease values and the market probe are shared.
// Work accounting, cursor acks and live directories stay on the individual
// path. Each caller still runs its own guarded routing.
const pulseWindows=new WeakMap();
async function sharedPulse(db, defer, now, actor, probe) {
  const scope=db.routingScope??db;
  let group=pulseWindows.get(scope);
  if(group && group.now===now && group.count<64){
    group.count++;
    if(actor)group.updates.set(actor.id,actor);
    const until=Date.now()+10000;
    for(let ms=3;!group.result && !group.failed && Date.now()<until;ms=Math.min(25,ms*2))
      await new Promise(resolve=>setTimeout(resolve,ms));
    if(!group.result)fail("UNAVAILABLE",503);
    return group.result;
  }
  group={now,count:1,updates:new Map()};
  if(actor)group.updates.set(actor.id,actor);
  pulseWindows.set(scope,group);
  const task=(async()=>{
    try{
      await new Promise(resolve=>setTimeout(resolve,2));
      if(pulseWindows.get(scope)===group)pulseWindows.delete(scope);
      const updates=group.updates;
      // A mode switch, reset or newer heartbeat can commit during the
      // coalescing window. Confirm only the submitted lease for each ID.
      const statements=updates.size
        ? [db.prepare(`update users set seen=? from json_each(?) q
             where users.id=json_extract(q.value,'$[0]') and active=1
             and seen=json_extract(q.value,'$[1]') and mode=json_extract(q.value,'$[2]')
             and stream_rev=json_extract(q.value,'$[3]') returning id`)
             .bind(now,JSON.stringify(Array.from(updates.values(),a=>a.snapshot))),probe]
        : [probe];
      const batch=await db.batch(statements);
      if(updates.size)for(const row of batch[0].results)updates.get(row.id).renewed=true;
      const result=batch.at(-1);
      return group.result={...result.results[0],size:result.meta?.size_after};
    }catch{
      group.failed=true;
      fail("UNAVAILABLE",503);
    }
  })();
  if(defer)defer(task);
  return task;
}

const upgrades=new WeakMap(),syncWindows=new WeakMap(),postWindows=new WeakMap(),replyWindows=new WeakMap();
async function admitSync(db, defer, sid, now, month, suffix, projection, args, quiet, write, idleActor, actor) {
  const scope=db.routingScope ?? db;
  const slot={sid,quiet,write,idleActor,actor};
  const windows=projection===null ? upgrades : write ? (write.parent ? replyWindows : postWindows) : syncWindows;
  let group=windows.get(scope);
  if (!group || group.now!==now || group.month!==month ||
      group.projection!==projection || group.args.length!==args.length ||
      args.some((v,i)=>v!==group.args[i]) || group.slots.length>=64) {
    group={now,month,projection,args,slots:[slot]};
    windows.set(scope,group);
    const task=flushSync(db,scope,group,suffix,windows);
    if(defer)defer(task);
    await task;
  } else {
    group.slots.push(slot);
    // Keep the follower alive on its own timer; neither the request nor
    // a resolver crosses request contexts. A lost leader fails closed.
    const end=Date.now()+10000;
    for(let ms=3;!slot.result && Date.now()<end;ms=Math.min(25,ms*2))
      await new Promise(resolve=>setTimeout(resolve,ms));
    if(!slot.result)return {failed:true,counted:true};
  }
  return slot.result;
}

async function flushSync(db,scope,group,suffix,windows) {
  const {slots,now,month,projection,args}=group;
  let committed=false;
  try {
    await new Promise(resolve=>setTimeout(resolve,2));
    if(windows.get(scope)===group)windows.delete(scope);
    if(slots.length===1)return;
    const write=slots[0].write;
    const upgrade=projection===null;
    const ids=JSON.stringify(slots.map(s=>write?[s.sid,s.write.key,s.write.prompt]:s.sid));
    const at=Math.max(now,Math.floor(Date.now()/1000));
    // One atomic snapshot. The meter advances for *all* requests, including
    // rejected ones. A valid session debits only its own quota bucket.
    const join=" from json_each(?) q cross join sessions s on s.id="+
      (write?"json_extract(q.value,'$[0]')":"q.value");
    const source=join+" where s.expires>? and s.expires>unixepoch()";
    // The command key and parent belong to the slot, not the account:
    // two tabs of one account may concurrently answer different questions.
    const lookup=write
      ? "select q.key slot,s.u,ik.h cachedHash,ik.result cachedResult"+
        write.parent.replace("i.p=?","i.p=json_extract(q.value,'$[2]')")+join+
        " cross join users a on a.id=s.u left join idempotency_keys ik"+
        " on ik.u=a.id and ik.k=json_extract(q.value,'$[1]')"+
        " where s.expires>? and s.expires>unixepoch() and a.active=1"
      : "select q.key slot,s.u"+source+(upgrade?" and exists(select 1 from users where id=s.u and active=1)":"");
    // Socket commands share the quota check, but the monthly counter is
    // charged at upgrade only. Never mix HTTP and socket windows.
    const results=await db.batch([
      ...(month?[db.prepare("insert into request_meter values(?,?) on conflict(month) do update set hits=hits+excluded.hits returning hits").bind(month,slots.length)]:[]),
      db.prepare(lookup).bind(ids,at),
      ...(upgrade ? [] : [db.prepare("insert into limits select s.u||?,1,?"+source+projection)
        .bind(suffix,now+120,ids,at,...args)]),
    ]);
    const [usage,sessions,admitted]=month ? results : [null,...results];
    committed=true;
    // RETURNING has no ordering guarantee. Only consume an admitted row
    // for the account belonging to this exact live session. Repeated tabs
    // share the same minute limit; each admitted row is used at most once.
    const users=new Map(sessions.results.map(row=>[row.slot,row]));
    if(upgrade){
      for(const [index,slot] of slots.entries())slot.result={
        actor:users.get(index)?.u,hits:usage.results[0].hits-slots.length+1+index,
        size:usage.meta?.size_after,
      };
      return;
    }
    const accepted=new Map();
    for(const row of admitted.results)if(row.actor_data){
      const actorData=JSON.parse(row.actor_data), id=actorData.id;
      if(!accepted.has(id))accepted.set(id,[]);
      accepted.get(id).push({row,actorData});
    }
    const firstHit=usage ? usage.results[0].hits-slots.length+1 : 0;
    const renew=new Map(), prune=[];
    const burst=month && !write && busyReads(scope,now,accepted.size);
    for(const [index,slot] of slots.entries()){
      const identity=users.get(index);
      const {row,actorData}=accepted.get(identity?.u)?.pop()??{};
      if(!month && !write && row?.n===1 && identity.u===slot.actor)prune.push(identity.u);
      const result={actorData,hits:firstHit+index,size:usage?.meta?.size_after,receipt:write && row && identity,
        check:[{results:row?[row]:[],meta:admitted.meta}]};
      // Only admitted, empty, high-load inboxes can share a refresh.
      // At sustained saturation keep one volunteer per 64 admissions
      // for optional invitations. No pending first delivery is throttled.
      const user=(slot.quiet || burst || slot.idleActor) && actorData;
      // Socket frames share only the otherwise per-user empty-inbox CAS.
      // Do not use the HTTP burst policy, or renew a reassigned session.
      const idleSocket=slot.idleActor && user?.id===slot.idleActor &&
        (user.quietPool===1 || slot.quiet) && user.seen<=now-10;
      if((month || idleSocket) && idleRespondent(user,now) && !renew.has(user.id)){
        if(!slot.quiet && burst && result.hits%64===0)slot.result=result;
        else {
          result.firstOnly=!!burst;
          renew.set(user.id,{slot,result,seen:user.seen,rev:user.stream_rev});
        }
      }else slot.result=result;
    }
    if(renew.size>1){
      try{
        // A new assignment, mode change, reset or pending question forces
        // ordinary routing. Respect the existing global expansion lease.
        const ids=JSON.stringify([...renew].map(([id,{seen,rev}])=>[id,seen,rev]));
        // Only first-wave-only sockets can skip a covered market. A single
        // reader with second-wave capacity requires a completely empty pool.
        // Never use the HTTP expansion lease to defer a socket's first offer.
        const quiet=month ? "coalesce((select v from config where k='wave_lease'),0)>unixepoch() or " :
          "(select v from config where k='market_epoch')=? or ";
        const drained=!month && [...renew.values()].some(({slot})=>!slot.quiet)
          ? "and not exists(select 1 from prompts where closed=0 and expires>unixepoch())" : "";
        const updated=await db.prepare(`update users not indexed set seen=?
          where rowid in (select a.rowid from json_each(?) q cross join users a
            on a.id=json_extract(q.value,'$[0]') and a.seen=json_extract(q.value,'$[1]')
            and a.stream_rev=json_extract(q.value,'$[2]'))
          and active=1 and mode='answer' ${drained}
          and (select v from config where k='gc')>unixepoch()
          and not exists(select 1 from opinion_queue)
          and not exists(select 1 from waiting_first where until_ts>unixepoch())
          and (${quiet}not exists(select 1 from prompts where closed=0 and expires>unixepoch()
              and kind!='follow' and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id))))
          returning id`).bind(now,ids,...(month?[]:[coveredEpochs.get(scope)??null])).all();
        for(const row of updated.results)renew.get(row.id).result.refreshed=true;
      }catch{ /* use normal per-request refresh */ }
    }
    for(const {slot,result} of renew.values())slot.result=result;
    // Reclaim only this actor's expired read bucket, once at a minute
    // boundary. Scattered clients and missed deletes still use normal GC.
    // No free-question, reward, write, or live quota key is eligible.
    if(prune.length){
      try{
        await db.prepare(`delete from limits where k in (
          select value||? from json_each(?)) and expires<unixepoch()`)
          .bind(":r"+(Math.floor(now/60)-3),JSON.stringify(prune)).run();
      }catch{ /* maintenance is independent of the committed admission */ }
    }
  } catch {
    for(const slot of slots)slot.result={failed:true,counted:committed};
  }
}

// Drive each capacity check from the responder's inbox, never from every
// open question. The CROSS JOIN fixes the order for SQLite with cold stats.
const openInbox =
  "from assignments a cross join prompts z on a.p=z.id where a.u=users.id and a.skip=0 and z.closed=0 and z.expires>unixepoch() and not exists(select 1 from responses r where r.p=a.p and (z.kind='adaptive' or r.u=a.u))";
// Automatic capacity is 3–5. Stop at a fixed bound >= cap. Only
// candidates strictly below capacity are scored, with exact counts.
const busy = `(case
  when users.cap<=3 then (select count(*) from (select 1 ${openInbox} limit 3))
  when users.cap<=5 then (select count(*) from (select 1 ${openInbox} limit 5))
  else (select count(*) ${openInbox}) end)`;
// Every busy slot requires one non-skipped assignment. A bounded
// upper bound avoids the prompt/response joins for sparse inboxes.
const hasRoom = `(case when (select count(*) from (select 1 from assignments where u=users.id and skip=0 limit 10))<min(cap,10) then 1 else ${busy}<cap end)`;

// Only call after the write commits. A failing adapter must not suppress
// other recipients or turn a committed operation into an error response.
// Ordinary authenticated reads recover dropped hints.
function wake(channel, method, user, reply) {
  if (!channel) return;
  try {
    const job = reply === undefined
      ? channel[method]?.(user)
      : channel[method]?.(user, reply);
    job?.catch?.(() => {});
  } catch { /* best effort */ }
}
function wakeAssignment(env, user) {
  wake(env.hub, "notify", user);
  wake(env.notices ?? env.feed, "assigned", user);
}
function wakeUpdate(env, user, reply) {
  wake(env.feed, "notify", user);
  wake(env.notices, "notify", user);
  // Only the existing private hub can use a committed response ID.
  wake(env.hub, "notify", user, reply);
}

const blocked =
  "not exists(select 1 from blocks where (u=prompts.u and v=?) or (v=prompts.u and u=?))";
const escrow = `coalesce((select micro from emp_balance where account='esc:'||prompts.id),0)`;
const earnedSQL =
  "exists(select 1 from movements where dst=? and kind='mine')";

// Use the same visibility, media, history and event projections for ordinary
// reads and the bounded first-reply projection inside authenticated preflight.
// Only a separate statement needs to re-check the preflight revision.
function snapshotQueries(u,now,ack,delta,cached,me,aged){
  const visible="prompts.id in (select id from prompts where u=? union all select p from assignments where u=? and skip=0)";
  // The revision journal is bounded to 12 entries. Bind IDs directly:
  // no JSON virtual table or second lookup by rowid for a single reply.
  const marks=set=>Array(set.size).fill("?").join(",");
  const promptFilter=delta?"prompts.id in ("+marks(delta.ps)+")":visible;
  const promptArgs=delta?[...delta.ps]:[u,u];
  const replyFilter=delta ? "(" + [
    delta.threads.size && "r.p in ("+marks(delta.threads)+")",
    delta.rs.size && "r.id in ("+marks(delta.rs)+")"
  ].filter(Boolean).join(" or ")+")" : visible;
  const replyArgs=delta?[...delta.threads,...delta.rs]:[u,u];
  const skip=delta && !delta.ps.size;
  const skipReplies=delta && !delta.rs.size && !delta.threads.size;
  const validate=me && (delta||cached);
  return [
    skip ? null : Array.of(
      "select prompts.rowid _pos,(closed=0 and expires>unixepoch() and prompts.u<>? and case when prompts.kind='adaptive' then 1 else not exists(select 1 from responses already where already.p=prompts.id and already.u=?) end) _rank,(select iif(recipient is null,1,2) from opinion_queue where p=prompts.id) opinion,(select deadline from opinion_queue where p=prompts.id and recipient=?) extraUntil,case when prompts.kind='adaptive' and prompts.u<>? and prompts.context='[]' and not exists(select 1 from follow_routes where child=prompts.id) then (select json_array(min(at)) from responses where p=prompts.id) end _wave,id,body,(select kinds from post_media where post=prompts.id and expires>unixepoch()) media,context,lang,tag,kind,(kind='adaptive' and exists(select 1 from responses where p=prompts.id)) covered,case when prompts.kind='adaptive' and inbox.at>=prompts.created+15 then inbox.at-prompts.created else 0 end rescue,(select refs from dag_paths where child=prompts.id) dagRefs,(select visible from dag_paths where child=prompts.id) dagVisible,coalesce((select tier from context_plans where child=prompts.id),0) level,(select visible_pins from context_plans where child=prompts.id) pinned,coalesce((select trimmed from follow_context where child=prompts.id),0) trimmed,exists(select 1 from follow_routes where child=prompts.id) continuation,exists(select 1 from follow_routes where child=prompts.id and preferred=?) returningToMe,expires,closed,created,case when inbox.skip=0 then 1 else exists(select 1 from assignments where p=prompts.id and skip=0) end delivered,(select parent from branches where child=prompts.id and author=?) parent,prompts.u=? mine,(select micro from priority_offers o where o.p=prompts.id and o.recipient=? and not exists(select 1 from responses r where r.p=o.p and r.u=o.recipient)) reward," +
        // Only pre-policy escrow is a manually releasable bounty.
        `case when ${escrow}>0 and not exists(select 1 from limits where k='award:'||prompts.id) then ${escrow} else 0 end` +
        " bounty from prompts left join assignments inbox on inbox.p=prompts.id and inbox.u=? where " + promptFilter + " and " +
        "(prompts.u=? or (inbox.skip=0 and "+blocked+"))" +
        " and expires>? order by (_rank and not covered) desc,created desc,prompts.rowid desc limit 40",
      u,u,u, u,u,u,u,u,u,
      ...promptArgs,
      u,u,u,now-day,
    ),
    skipReplies ? null : Array.of(
      "select r.rowid _pos,r.id,r.p,r.body,(select kinds from post_media where post=r.id and expires>unixepoch()) media,r.u=? mine,case when prompts.u=? then exists(select 1 from movements m where m.p=r.p and m.r=r.id and m.src=prompts.u and m.kind='tip') else 0 end tipped from responses r join prompts on prompts.id=r.p join assignments a on a.u=r.u and a.p=r.p where prompts.expires>? and " + replyFilter + " and " +
        "(prompts.u=? or (r.u=? and a.skip=0 and "+blocked+"))" +
        " and not exists(select 1 from blocks where (u=? and v=r.u) or (v=? and u=r.u)) order by r.rowid desc limit 300",
      u,u,now-day,...replyArgs,
      u,u,u,u,u,u,
    ),
    cached ? null : Array.of(
      `select coalesce((select micro from emp_balance where account=?),0) balance,
        coalesce((select sum(${escrow}) from prompts where u=?),0) reserved,
        case when ? then 1 else ${earnedSQL} end unlocked`,
      u,
      u,
      +aged,
      u,
    ),
    cached ? null : Array.of(
      // CHECK(src<>dst) makes the two index streams disjoint. SQLite
      // merges them in descending time order, using id for ties.
      `select kind,at,delta from (
        select id,kind,at,-amount delta from movements where src=? and src!='mint'
        union all
        select id,kind,at,amount delta from movements where dst=?
        order by at desc,id desc limit 25
      )`,
      u,u,
    ),
    // Same read transaction, one result for events, credential IDs and cache validation.
    Array.of(`select
      (select json_group_array(json_object('id',id,'p',p)) from
        (select id,p from user_events where u=? and id>? order by id limit 100)) events,
      (select json_group_array(id) from keys where u=?) ids,
      ${validate ? "exists(select 1 from users where id=? and active=1 and stream_rev=? and coalesce((select v from config where k='erasure_epoch'),0)=?)" : "1"} valid`,
      u,ack,u,...(validate?[u,me.stream_rev,me.erased]:[])),
  ];
}

function packSnapshot(queries){
  const fields=[
    "_pos,_rank,opinion,extraUntil,_wave,id,body,media,context,lang,tag,kind,covered,rescue,dagRefs,dagVisible,level,pinned,trimmed,continuation,returningToMe,expires,closed,created,delivered,parent,mine,reward,bounty",
    "_pos,id,p,body,media,mine,tipped","balance,reserved,unlocked","kind,at,delta","events,ids,valid"
  ];
  const args=[],names=[],columns=[],aliases=[];
  queries.forEach((entry,i)=>{
    if(!entry)return;
    const [query,...values]=entry;
    args.push(...values);
    names.push(fields[i].split(","));
    aliases.push("q"+i);
    columns.push("(select json_group_array(json_array("+fields[i]+")) from ("+query+"))");
  });
  return {args,columns,aliases,decode:parts=>parts.map((rows,i)=>rows.map(
    values=>Object.fromEntries(names[i].map((key,j)=>[key,values[j]]))))};
}

export async function api(req, env) {
  const metrics = req.method === "GET" && new URL(req.url).pathname === "/api/sync/events" &&
    Math.random() < 0.01 ? sampleSync(env.DB, env.stream ? "ws" : "http") : null;
  if (metrics) env = {...env, DB: metrics.DB};
  let entered=false;
  const usage = env.meterInBatch ? { date: new Date(), counted: false } : null;
  try {
    const hint=env.feed && !env.stream && req.method==="GET" &&
      new URL(req.url).pathname==="/api/sync/events" && req.headers.get("X-NE3XS-Recovery");
    if(hint && hint!=="start" && req.headers.get("X-NE3XS-Client")==="1"){
      const session=req.headers.get("cookie")?.match(/(?:^|; *)__Host-ne3xs=([a-f0-9-]+)/)?.[1];
      if(session) await env.feed.wait(await hash(session),hint,req.signal).catch(()=>{});
      if(req.signal.aborted)return new Response(null,{status:204});
    }
    (env.headroom ?? local).enter();
    entered=true;
    let ticket;
    const response=await handle(req,hint?{...env,arm:(s,u)=>{
      try{ticket=env.feed.arm(s,u)}catch{}
    }}:env,usage);
    if(ticket && response.ok)response.headers.set("X-NE3XS-Recovery",ticket);
    return response;
  } catch (e) {
    let msg = String(e.cause || e);
    if (e.status) return json({ error: e.message, limitReason: e.limitReason, retryMs:e.retryMs }, e.status);
    if (e instanceof z.ZodError) return json({ error: "INVALID_INPUT" }, 400);
    if (msg.includes("QUEUE_SATURATED"))
      return json({ error: "QUEUE_SATURATED" }, 429);
    if (msg.includes("first_question.u")) return json({error:"PRICE_CHANGED"},409);
    if (msg.includes("INSUFFICIENT_EMP"))
      return json({ error: "INSUFFICIENT_EMP" }, 409);
    if (/constraint|ALREADY_RATED/i.test(msg))
      return json({ error: "CONFLICT" }, 409);
    const category = msg.match(
      /no such column|no such table|syntax error|foreign key mismatch|not authorized|SQLITE_[A-Z_]+|wrong number|too many|type mismatch|unsupported type|ambiguous column|readonly|not supported|invalid parameter/i,
    )?.[0];
    console.error(
      "NE3XS",
      e.name,
      category || (msg.includes("D1") ? "database" : "request"),
    );
    return json({ error: "UNAVAILABLE", source: /D1_ERROR|D1_EXEC_ERROR/.test(msg) ? "d1" : "worker" }, 503);
  } finally {
    if(entered)(env.headroom ?? local).leave();
    // Requests rejected before the preflight (bad origin, invalid body,
    // missing cookie) also consume a request. No retries after a committed batch.
    if (usage && !usage.counted)
      await meter(env.DB).catch(() =>
        console.warn("Request meter unavailable"),
      );
    if (metrics) console.info("NE3XS sync", JSON.stringify(metrics.report()));
  }
}
async function handle(req, env, usage) {
  const url = new URL(req.url),
    path = url.pathname.slice(5),
    now = Math.floor(Date.now() / 1000),
    db = env.DB;
  const sql = (s, ...args) =>
      args.length ? db.prepare(s).bind(...args) : db.prepare(s),
    one = (...a) => sql(...a).first(),
    all = async (...a) => (await sql(...a).all()).results;
  if (path === "health")
    return json({
      ok: !!(await one("select count(*) n from config")),
      media: !!env.BUCKET,
    });
  if (
    req.headers.get("X-NE3XS-Client") !== "1" ||
    (req.method === "POST" && req.headers.get("Origin") !== url.origin)
  )
    fail("FORBIDDEN", 403);
  if (path.startsWith("rtc/")) fail("FEATURE_DISABLED",403);
  const post = req.method === "POST";
  if (!post && req.method !== "GET") fail("METHOD", 405);
  let b;
  if (post && path!=="upload") {
    if (!Object.hasOwn(schema, path)) fail("NOT_FOUND", 404);
    if (!req.headers.get("Content-Type")?.startsWith("application/json"))
      fail("JSON_REQUIRED");
    let raw = "",
      reader = req.body?.getReader(),
      dec = new TextDecoder(),
      bytes = 0;
    if (!reader) fail("EMPTY");
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((bytes += value.length) > (path==="emp/replica"?1910000:180000)) fail("TOO_LARGE", 413);
      raw += dec.decode(value, { stream: true });
    }
    try {
      if (!parsers.has(path)) parsers.set(path, z.strictObject(schema[path]));
      b = parsers.get(path).parse(JSON.parse(raw + dec.decode()));
    } catch {
      fail("INVALID_INPUT");
    }
  }
  const views=path==="viewed" && b?.also ? [b.r,...b.also] : null;
  if(views && new Set(views).size!==views.length)fail("INVALID_INPUT");
  const units=views?.length??1;
  const sessionHash = hash(
    req.headers
      .get("cookie")
      ?.match(/(?:^|; *)__Host-ne3xs=([a-f0-9-]+)/)?.[1] || "",
  );
  // Both digests use the validated, immutable request. No database work
  // or identity checks are skipped, and no digest is shared across requests.
  const [sid, writeHash] = await Promise.all([
    sessionHash,
    post && (path === "prompt" || path === "reply")
      ? hash(path + JSON.stringify(b))
      : null,
  ]);
  const auth = post && ["options", "finish"].includes(path);
  const capacity={...(env.headroom ?? local).read()};
  let pressure = env.pressure ?? 0;
  const pool=!usage && env.stream && env.socketActor && env.syncPool?.db===db ? env.syncPool : null;
  const preflight = async (checks) => {
    if (!usage) return db.batch(checks);
    const [entry, ...rows] = await db.batch([
      meterStatement(db, usage.date),
      ...checks,
    ]);
    usage.counted = true;
    usage.hits = entry.results[0].hits;
    pressure = budget(
      usage.hits,
      entry.meta?.size_after ?? 0,
      usage.date,
    );
    return rows;
  };
  const syncRequest = !post && path === "sync/events";
  const composing = syncRequest && url.searchParams.get("typing");
  const watching = syncRequest && url.searchParams.get("wait");
  const signalLive = composing && id.safeParse(composing).success;
  const watchLive = watching && id.safeParse(watching).success;
  const sessionJoin = " from sessions s join users a on a.id=s.u";
  const validSession = " where s.id=? and s.expires>? and a.active=1";
  const account = sessionJoin + validSession;
  const minute = Math.floor(now / 60);
  const command =
    post && path!=="upload" && !auth && path !== "logout";
  const requestId = req.headers.get("Idempotency-Key");
  const priorAlias=syncRequest && env.stream && aliasesByStream.get(env.stream);
  const aliasHit=priorAlias && priorAlias.sid===sid && now>=priorAlias.at && now-priorAlias.at<15;
  const needsAlias=path!=="mode" && path!=="viewed" && path!=="upload" && path!=="files";
  const readAlias=needsAlias && !aliasHit;
  let me, secret, net, previous, preflightSize, replyParent, ownerProjection;
  if (path === "live/check" && !post) {
    if(usage){
      const shared=await admitSync(db,env.defer,sid,now,usage.date.toISOString().slice(0,7),"",null,[]);
      if(shared?.failed){
        usage.counted=shared.counted;
        fail("UNAVAILABLE",503);
      }
      let actor;
      if(shared){
        usage.counted=true;
        pressure=budget(shared.hits,shared.size??0,usage.date);
        actor=shared.actor;
      }else{
        const [session]=await preflight([sql("select a.id"+account,sid,now)]);
        actor=session.results[0]?.id;
      }
      if(pressure>=3)fail("LIMIT",403);
      if(!actor)fail("LOGIN",401);
      env.onActor?.(actor);
      return json({ok:true,pressure});
    }
    const session=await one("select a.id"+account,sid,now);
    if(!session)fail("LOGIN",401);
    env.onActor?.(session.id);
    return json({ ok: true });
  }
  if (auth) {
    const initial = await preflight([
      sql("select v from secrets where k='alias'"),
      sql("select a.id" + account, sid, now),
    ]);
    secret = initial[0].results[0]?.v;
    me = initial[1].results[0];
  } else {
    if (!req.headers.get("cookie")?.includes("__Host-ne3xs="))
      fail("LOGIN", 401);
    // One trip to D1. A stale connection pays the same auth and quota checks
    // as HTTP. None of the internal columns are serialized into a snapshot.
    const sample=syncRequest && env.onSample ? new Date() : null;
    const marketFields =
      syncRequest
        ? `,
      coalesce((select v from config where k='premium'),0) premium,case when a.mode='answer' then (select v from config where k='market_epoch') end marketEpoch`
        : "";
    const watched =
      syncRequest && (env.stream || req.headers.has("X-NE3XS-Revision"))
        ? `,
      coalesce((select v from config where k='erasure_epoch'),0) erased`
        : "";
    const parent =
      path === "reply"
        ? `,(select json_object('u',p.u,'kind',p.kind,'created',p.created,'priority',p.priority,'reward',(select micro from priority_offers where p=i.p and recipient=i.u),'metered',exists(select 1 from metered_extra where p=i.p)) from assignments i join prompts p on p.id=i.p where i.p=? and i.u=a.id and i.skip=0
        and not exists(select 1 from blocks where (u=p.u and v=i.u) or (v=p.u and u=i.u))) replyOwner`
        : "";
    // Keep the validated session, command receipt and quota update in one statement.
    // 0 = first use, 1 = prior use, otherwise the rolling free-slot deadline.
    // Before rollout, a recent unpaid question also consumes the first slot.
    const questionState = `,coalesce(
      (select expires from limits where k=a.id||':free-question'),
      (select created+86400 from prompts p where p.u=a.id and p.created>unixepoch()-86400
       and not exists(select 1 from movements m where m.p=p.id and m.kind='question')
       order by created desc limit 1),
      (exists(select 1 from first_question where u=a.id) or exists(select 1 from prompts where u=a.id))
    ) asked`;
    // Empty inbox on initial or stateless sync: prove absence from every source
    // inside the authenticated statement, including legacy account data.
    const initialLive=syncRequest && (!env.stream?.rows || (env.stream.emptyInbox &&
      now>=env.stream.until)) &&
      // The protocol defaults an omitted cursor to zero. A plain HTTP
      // subscriber is eligible for the same authenticated empty snapshot.
      !watching && !composing && !url.searchParams.has("work") &&
      (url.searchParams.get("cursor")??"0")==="0";
    // Account registration increments the revision once for its key.
    // Still require an empty history and recheck the revision on renewal.
    const emptyFields=initialLive ? `,case when (a.stream_rev=0 or
      (a.stream_rev=1 and exists(select 1 from keys where u=a.id)))
      and a.mode in ('ask','answer')
      and not exists(select 1 from prompts where u=a.id)
      and not exists(select 1 from assignments where u=a.id and skip=0)
      and not exists(select 1 from emp_balance where account=a.id)
      and not exists(select 1 from movements where src=a.id)
      and not exists(select 1 from movements where dst=a.id)
      and not exists(select 1 from user_events where u=a.id)
      then (select json_group_array(id) from keys where u=a.id) end emptyKeys,
      case when not exists(select 1 from prompts where closed=0 and expires>unixepoch())
        then case when coalesce((select v from config where k='gc'),0)>unixepoch() then 1 else 2 end end quietPool` : "";
    // A just-committed reply already ran the first-slot refill. Check whether
    // routing could add anything before repeating the market and candidate scans.
    const afterReply=syncRequest && env.stream?.answered && !watching &&
      !composing && !url.searchParams.has("work") && !env.hub;
    // A fresh, unanswered assignment already occupies this inbox.
    // Avoid running another global expansion pass on the delivery read.
    // Leave the pulse due for the next read. Keep unserved questions,
    // older prompts and queue recovery on the full path.
    const receiving=syncRequest && !afterReply && !watching && !env.hub && !env.stream?.refill;
    // A burst of empty HTTP inboxes must not start one global dispatch
    // sweep per viewer. Only defer one tick when all open roots already
    // have the complete initial wave and no second-wave answer exists.
    // Leave seen untouched. A reset, skip, reply or wave deadline bypasses it.
    const idleTick=receiving && initialLive && !env.stream;
    const fullWave=idleTick ? ` when a.mode='answer' and a.stream_rev=0
      and a.seen<=? and a.seen>? and a.seen>unixepoch()-45
      and exists(select 1 from prompts where closed=0 and expires>unixepoch())
      and not exists(select 1 from prompts h where h.closed=0 and h.expires>unixepoch()
        and (h.kind!='adaptive' or h.created<=unixepoch()-15
          or exists(select 1 from responses where p=h.id)
          or not exists(select 1 from assignments i where i.p=h.id and i.skip=0 limit 1 offset 2)))
      then 2` : "";
    // A socket that just received an assignment can reach the ten-second
    // presence deadline while it was connecting. Renew separately only for
    // an already active plain inbox. Expired, work and reset reads still route.
    const renewDelivery=env.stream?.emptyInbox && !composing &&
      !url.searchParams.has("work") && (url.searchParams.get("cursor")??"0")==="0";
    const deliveryAge=renewDelivery
      ? "(a.seen>unixepoch()-10 or (a.seen>=unixepoch()-45 and coalesce((select v from config where k='gc'),0)>unixepoch()))"
      : "a.seen>unixepoch()-10";
    const fastInbox=receiving ? `,case when a.mode='answer' and a.seen<=unixepoch()-5 and ${deliveryAge}
      and exists(select 1 from assignments i join prompts h on h.id=i.p
        where i.u=a.id and i.skip=0 and i.at>=unixepoch()-9 and h.kind='adaptive'
        and h.closed=0 and h.expires>unixepoch()
        and not exists(select 1 from responses where p=i.p))
      and not exists(select 1 from waiting_first where until_ts>unixepoch())
      and not exists(select 1 from prompts h where h.closed=0 and h.expires>unixepoch()
        and (h.kind!='adaptive' or (h.created<unixepoch()-9 and not exists(select 1 from responses where p=h.id))))
      then 1${fullWave} end routed` : "";
    const routed=afterReply ? `,case when a.mode='answer' and a.seen<=unixepoch()-5 and a.seen>unixepoch()-10
      and coalesce((select v from config where k='gc'),0)>unixepoch()
      and not exists(select 1 from prompts h where h.closed=0 and h.expires>unixepoch()
        and h.kind!='follow' and (h.kind!='adaptive' or not exists(select 1 from responses where p=h.id)
          or (h.u<>a.id and not exists(select 1 from assignments where p=h.id and u=a.id))))
      then 1 end routed` : fastInbox;
    // Only sync consumes the revision journal. Media needs just the authenticated
    // ID; no alias key, activity history or previous command receipts.
    const fields=syncRequest
      ? ["id","created","mode","seen","lang","tags","cap","stream_rev","sync_changes","secret"]
      : path==="upload" || path==="files" ? ["id"] : ["id","created","mode","lang","secret"];
    if(afterReply || receiving)fields.push("routed");
    if(sample)fields.push("monthHits");
    if(initialLive)fields.push("emptyKeys","quietPool");
    if(syncRequest)fields.push("legacyQueue");
    if(syncRequest || path==="prompt")fields.push("asked");
    if(syncRequest)fields.push("premium","marketEpoch");
    if(watched)fields.push("erased");
    if(watchLive)fields.push("writing","offerable");
    // A repeated read of the same waiting thread cannot claim another
    // invitation until the next pulse. Check the current DB timestamp to
    // preserve resets from other tabs. A new wait or refill always rechecks.
    const sameWait=watchLive && env.stream?.waitFor===watching && !env.stream.refill;
    const recentSeen=sameWait && env.stream.lastPulse>now-5 && env.stream.lastSeen
      ? env.stream.lastSeen : null;
    const localFrame=!usage && env.feed?.localHint && !env.hub;
    const batchCommand=post && ((usage && !env.feed) || localFrame) && (path==="prompt" || path==="reply")
      && id.safeParse(requestId).success;
    // A first reply can arrive before the first waiting read. In that case
    // require a retained empty inbox. Never infer access from a notification.
    // Both paths verify ownership in SQL and the journal before use below.
    const firstWait=watchLive && env.stream?.waitFor===null && !env.stream.refill &&
      env.stream.emptyInbox && env.stream.rows?.prompts.length===0 &&
      env.stream.rows.replies.length===0;
    const cursor=(sameWait || firstWait) && Number(url.searchParams.get("cursor")??0);
    if(localFrame && (sameWait || firstWait) && env.notified && env.socketActor && !composing &&
       !url.searchParams.has("work") && Number.isSafeInteger(cursor) && cursor>=0 &&
       now<env.stream.rows?.until && now<env.stream.empView?.until &&
       (firstWait || env.stream.rows.prompts.some(p=>p.id===watching && p.mine && p.kind==="adaptive" &&
         !p.closed && !p.covered && p.delivered && p.context==="[]"))){
      const thread=new Set([watching]);
      ownerProjection=packSnapshot(snapshotQueries(env.socketActor,now,cursor,
        {ps:thread,threads:thread,rs:new Set()},true));
      fields.push("ownerRows");
    }
    const ownerColumn=ownerProjection ? `,case when a.id=? and a.mode='ask'
      and exists(select 1 from prompts where id=? and u=a.id and closed=0 and expires>unixepoch()
        and kind='adaptive' and context='[]')
      and not exists(select 1 from responses where p=? limit 1 offset 4)
      then cast(json_array(${ownerProjection.columns.join(",")}) as text) end ownerRows` : "";
    const commonFields=fields.slice();
    if(parent)fields.push("replyOwner");
    if(command)fields.push("cachedHash","cachedResult");
    if(path==="viewed")fields.push("viewTarget");
    const suffix=":"+(post?"w":"r")+minute;
    const grouped=pool && syncRequest && !afterReply && !watching && !composing &&
      !url.searchParams.has("work");
    const projectionFor=(fields,packed)=>
        " on conflict(k) do update set n=n+excluded.n where n<? returning n,"+
        "(select "+(grouped?"json_array("+fields.join(",")+")":
          "json_object("+fields.map(f=>"'"+f+"',"+f).join(",")+")")+" from (select a.*,"+(readAlias?"(select v from secrets where k='alias')":"null")+" secret" +
          (syncRequest ? ",case when a.mode='answer' then exists(select 1 from opinion_queue limit 1) end legacyQueue" : "") +
          ((syncRequest || path==="prompt") ? questionState : "") +
          (sample ? ",(select hits from request_meter where month=?) monthHits" : "") +
          routed + emptyFields + marketFields +
          watched +
          (watchLive
            ? `,exists(select 1 from composing t join prompts h on h.id=t.p join assignments i on i.p=t.p and i.u=t.u where t.p=? and h.u=a.id and i.skip=0 and t.until_ts>unixepoch() and not exists(select 1 from blocks where (u=t.u and v=a.id) or (v=t.u and u=a.id))) writing,
                ${sameWait?"case when a.seen>? or a.seen=? then null else ":""}exists(select 1 from prompts h where h.closed=0 and h.expires>unixepoch()
                and h.kind='adaptive' and h.u<>a.id
                and not exists(select 1 from responses where p=h.id)
                and not exists(select 1 from assignments where p=h.id and u=a.id))${sameWait?" end":""} offerable`
            : "") +
          ownerColumn + (packed?"":parent) +
          (views ? ",(select json_group_array(r.u) from responses r join prompts p on p.id=r.p where r.id in (select value from json_each(?)) and p.u=a.id and r.u<>a.id) viewTarget" : path==="viewed" ? ",(select json_object('r',r.u,'p',p.u) from responses r join prompts p on p.id=r.p where r.id=?) viewTarget" : "") +
          (command && !packed
            ? ",ik.h cachedHash,ik.result cachedResult" +
              " from users a left join idempotency_keys ik on ik.u=a.id and ik.k=?"
            : " from users a") +
          " where a.active=1 and a.id=substr(limits.k,1,length(limits.k)-?))) actor_data";
    const quotaArgs=[
        post?61-units:90,
        ...(sample?[sample.toISOString().slice(0,7)]:[]),
        ...(idleTick?[now-5,now-10]:[]),
        ...(watchLive ? [watching] : []),
        ...(sameWait ? [now-5,recentSeen] : []),
        ...(ownerProjection?[env.socketActor,watching,watching,...ownerProjection.args]:[]),
        ...(parent ? [b.p] : []),
        ...(path==="viewed"?[views?JSON.stringify(views):b.r]:[]),
        ...(command ? [requestId] : []),
        suffix.length,
    ];
    const quotaTail=projectionFor(fields,false);
    const socketRead=localFrame && env.stream && !env.syncPool && syncRequest &&
      !watching && !composing && !url.searchParams.has("work");
    const idleActor=socketRead && initialLive && !env.stream.refill && !pressure && env.socketActor;
    const batchRead=idleTick && usage && !sample && !env.feed;
    const shared=batchCommand
      ? await admitSync(db,env.defer,sid,now,usage?.date.toISOString().slice(0,7),suffix,
          projectionFor(commonFields,true),[60,suffix.length],false,{parent,key:requestId,prompt:b.p})
      : socketRead || batchRead
        ? await admitSync(db,env.defer,sid,now,usage?.date.toISOString().slice(0,7),suffix,quotaTail,quotaArgs,(idleTick || !!idleActor) && capacity.goal===1,null,idleActor,env.socketActor)
        : null;
    if(shared?.failed){
      if(usage)usage.counted=shared.counted;
      fail("UNAVAILABLE",503);
    }
    if(shared && usage){
      usage.counted=true;
      pressure=budget(shared.hits,shared.size??0,usage.date);
    }
    // Bind both the session hash and the actor observed at upgrade. A stale
    // or revoked association cannot receive a different participant's data.
    const check=grouped ? [await pool.submit(
      "insert into limits select a.id||?,1,? from batch b "+
      "cross join sessions s on s.id=json_extract(b.value,'$[0]') "+
      "cross join users a on a.id=s.u where s.u=json_extract(b.value,'$[1]') "+
      "and s.expires>? and s.expires>unixepoch() and a.active=1"+quotaTail,
      [suffix,now+120,now,...quotaArgs],env.socketActor,[sid,env.socketActor]
    )] : shared?.check ?? await preflight([
      sql("insert into limits select s.u||?,"+units+",? from sessions s where s.id=? and s.expires>?"+quotaTail,
        suffix,now+120,sid,now,...quotaArgs),
      ...(signalLive
        ? [
            sql(
              `insert into composing
 select h.id,a.id,unixepoch(),unixepoch()+6 from prompts h join assignments i on i.p=h.id join users a on a.id=i.u join sessions s on s.u=a.id
 where h.id=? and s.id=? and s.expires>? and a.active=1 and i.skip=0 and h.closed=0 and h.expires>unixepoch()
 and changes()=1 and not exists(select 1 from responses where p=h.id)
 and not exists(select 1 from blocks where (u=a.id and v=h.u) or (u=h.u and v=a.id))
 on conflict(p) do update set u=excluded.u,until_ts=excluded.until_ts where composing.until_ts<=unixepoch()+3 and (composing.u=excluded.u or composing.until_ts<=unixepoch())`,
              composing,
              sid,
              now,
            ),
            // Extend only a live invitation belonging to this session. Never
            // revive an expired lease or transfer the client's draft text.
            sql(`update opinion_queue as o set deadline=min(unixepoch()+30,
                   (select expires from prompts where id=o.p))
              where o.p=? and o.deadline>unixepoch() and o.deadline<unixepoch()+30
              and exists(select 1 from sessions s join users a on a.id=s.u
                join assignments i on i.u=a.id and i.p=o.p join prompts h on h.id=i.p
                where s.id=? and s.expires>unixepoch() and a.id=o.recipient
                and a.active=1 and a.mode='answer' and i.skip=0
                and h.closed=0 and h.expires>unixepoch()
                and not exists(select 1 from blocks where (u=a.id and v=h.u) or (u=h.u and v=a.id))
                and not exists(select 1 from responses where p=o.p and u=a.id))`,
              composing,sid),
          ]
        : []),
    ]);
    if (!check[0].results.length) {
      const session=await one("select a.id"+account,sid,Math.max(now, Math.floor(Date.now()/1000)));
      if(!session || (env.socketActor && session.id!==env.socketActor))fail("LOGIN",401);
      if(!post)throw Object.assign(new Error("QUEUE_SATURATED"),{
        status:429,limitReason:"read",retryMs:Math.max(1,(minute+1)*60000-Date.now())
      });
      fail("QUEUE_SATURATED",429,"write");
    }
    const row=check[0].results[0];
    if(!grouped && !row.actor_data)fail("LOGIN",401);
    me=grouped ? Object.fromEntries(fields.map((field,i)=>[field,row.values[i]])) :
      shared?.actorData ?? JSON.parse(row.actor_data);
    if(env.socketActor && me.id!==env.socketActor)fail("LOGIN",401);
    // A frame can miss its group during GC, especially on a slow digest.
    // Reclaim the same expired key on a singleton's first read of the minute.
    if(!shared && socketRead && env.socketActor && env.stream.stamp && row.n===1){
      try{
        await sql("delete from limits where k=? and expires<unixepoch()",
          me.id+":r"+(minute-3)).run();
      }catch{ /* ordinary GC also reclaims expired keys */ }
    }
    if(shared?.refreshed)me.seen=now;
    // Even when the lease expires mid-window and a normal routing sweep
    // becomes mandatory, avoid repeating the optional market scan per slot.
    // A single admitted reader that missed the 2ms batch must respect
    // the same sustained-burst cadence. Never defer first-wave dispatch.
    if(shared?.firstOnly || (!shared && batchRead &&
        busyReads(db.routingScope ?? db,now,1) && usage.hits%64!==0 &&
        idleRespondent(me,now)))capacity.goal=1;
    if(shared?.receipt){
      const {u:owner,cachedHash,cachedResult,replyOwner}=shared.receipt;
      if(owner!==me.id)fail("LOGIN",401);
      Object.assign(me,{cachedHash,cachedResult,replyOwner});
    }
    secret = aliasHit ? priorAlias.key : me.secret;
    if(syncRequest && env.stream && secret && !aliasHit)
      aliasesByStream.set(env.stream,{sid,key:secret,at:now});
    preflightSize = check[0].meta?.size_after;
    if(sample){
      pressure=budget(me.monthHits??0,preflightSize??0,sample);
      env.onSample(pressure,sample.getTime());
    }
    // The indexed lookup is scoped to the authenticated account. The
    // unique write and conflict replay below still serialize concurrent retries.
    if (command && me.cachedHash != null)
      previous = { h: me.cachedHash, result: me.cachedResult };
    if (me.replyOwner) replyParent = { id: b.p, ...JSON.parse(me.replyOwner) };
  }
  const u = me?.id;
  capacity.prices=[0,1,1];
  const cleanupMedia = async () => {
    const task=sweepMedia(env).catch(()=>console.warn("Media cleanup deferred"));
    if(env.defer){try{env.defer(task)}catch{await task}}else await task;
  };
  if(path==="upload" && post){
    const {token,kinds,cleanupDue}=await stage({req,env,sql,u,now,pressure});
    if(cleanupDue)await cleanupMedia();
    return json({token,kinds});
  }
  if(path==="files" && !post)return readMedia({env,one,u,url});
  if(path==="emp/replica"){
    if(!post || !u || !secret || b.account!==await mac(secret,"local:"+u)) fail("FORBIDDEN",403);
    const material=await mac(secret,"emp/replica/v1:"+u);
    const key=Uint8Array.from(material.match(/../g),x=>parseInt(x,16));
    return json(await replica({u,b,now,sql,one,all,db,key}));
  }
  if (
    pressure >= 3 &&
    path === "options" && b.kind === "signup"
  )
    fail("BUDGET_PAUSE", 429);
  if (needsAlias && !secret) {
    const initialize=async()=>{
      await sql("insert or ignore into secrets values('alias',?)",uuid()+uuid()).run();
      return (await one("select v from secrets where k='alias'")).v;
    };
    secret=pool ? await pool.initialize(initialize) : await initialize();
  }
  let authLimit;
  if (auth) {
    const addr = ip.process(req.headers.get("CF-Connecting-IP") || "0.0.0.0");
    net = await mac(
      secret,
      "net:" +
        addr
          .toByteArray()
          .slice(0, addr.kind() === "ipv4" ? 3 : 6)
          .join("."),
    );
    authLimit = sql(
      "INSERT INTO limits VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=n+1 WHERE n<40 RETURNING n",
      net + ":w" + minute,
      now + 120,
    );
    if (path === "options" && b.kind !== "signup" && !(await authLimit.first()))
      fail("QUEUE_SATURATED", 429);
  }
  const guard = (s, ...a) =>
      sql(
        "INSERT INTO guards VALUES(1,CASE WHEN " + s + " THEN 1 ELSE 0 END)",
        ...a,
      ),
    clear = sql("DELETE FROM guards");
  // CHECK(ok=1) aborts the whole batch on failure. A successful mutation
  // leaves the guard table untouched, so no cleanup write is needed.
  const requireOne=()=>sql("insert into guards select 1,0 where changes()<>1");
  const move = (src, dst, amount, kind, p = null, r = null) =>
    sql(
      "insert into movements values(?,?,?,?,?,?,?,?,?)",
      movementId(),
      src,
      dst,
      amount,
      kind,
      p,
      r,
      now,
      u || null,
    );
  if (auth) {
    // Restrict ceremonies to the canonical relying party or the local HTTPS lab.
    const localRP = url.protocol === "https:" && url.hostname === "localhost";
    if (!localRP && url.origin !== "https://ne3xs.com") fail("FORBIDDEN", 403);
    const rpID = localRP ? "localhost" : "ne3xs.com";
    const registration = async user => generateRegistrationOptions({
      rpID, rpName:"NE3XS", userName:"NE3XS "+user.slice(0,6), userID:enc.encode(user),
      authenticatorSelection:{ residentKey:"required", userVerification:"required" },
      excludeCredentials: u===user ? await all("select id from keys where u=?",user) : [],
    });
    if (path === "options") {
      if (b.kind === "signup" && !b.age) {
        if (!(await authLimit.first())) fail("QUEUE_SATURATED", 429);
        fail("AGE_GATE_REQUIRED", 403);
      }
      const change = b.kind==="add" || b.kind==="remove";
      if ((change || b.kind==="erase") && !u) fail("LOGIN",401);
      if ((b.kind==="remove") !== !!b.key) fail("INVALID_INPUT");
      const user=b.kind==="signup"?uuid():u||"", cid=uuid();
      const options=b.kind==="signup" ? await registration(user)
        : await generateAuthenticationOptions({rpID,userVerification:"required",
            ...(change?{allowCredentials:await all("select id from keys where u=?",u)}:{})});
      // A signup creates a challenge only if the preceding rate-limit write
      // admitted the request in this same atomic batch.
      const signup = b.kind === "signup";
      const create = sql(
        "insert into challenges select ?,?,?,?,1,?" +
          (signup ? " where changes()=1" : ""),
        cid,
        user,
        change ? "verify-"+b.kind : b.kind,
        change ? JSON.stringify({sid,key:b.key,challenge:options.challenge}) : options.challenge,
        now + (change?120:240),
      );
      if (signup) {
        const [limit] = await db.batch([authLimit, create]);
        if (!limit.results.length) fail("QUEUE_SATURATED", 429);
      } else await create.run();
      return json({ options, challenge: cid });
    }
    const [limit, challenge] = await db.batch([
      authLimit,
      sql(
        "DELETE FROM challenges WHERE changes()=1 AND id=? AND age_confirmed=1 AND expires>? RETURNING *",
        b.challenge,
        now,
      ),
    ]);
    if (!limit.results.length) fail("QUEUE_SATURATED", 429);
    const c = challenge.results[0];
    if (!c) fail("EXPIRED", 403);
    const change=["verify-add","verify-remove","register-extra"].includes(c.kind);
    if(!change && !["signup","login","erase"].includes(c.kind))fail("EXPIRED",403);
    const proof=change?JSON.parse(c.value):null;
    if(change && (!u || c.u!==u || proof.sid!==sid))fail("AUTH",403);
    let opts = {
      response: b.credential,
      expectedChallenge: change ? proof.challenge : c.value,
      expectedOrigin: url.origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    };
    let tx = [],
      user = c.u;
    if(change)tx.push(guard("exists(select 1"+account+" and a.id=? and s.expires>unixepoch())",sid,now,u),clear);
    if (["login","erase","verify-add","verify-remove"].includes(c.kind)) {
      let k = await one(
        "SELECT keys.* FROM keys JOIN users ON keys.u=users.id WHERE keys.id=? AND active=1",
        str.parse(b.credential.id),
      );
      if (!k) fail("AUTH", 403);
      let v = await verifyAuthenticationResponse({
        ...opts,
        credential: {
          id: k.id,
          publicKey: new Uint8Array(JSON.parse(k.pub)),
          counter: k.counter,
        },
      }).catch(() => null);
      if (!v?.verified) fail("AUTH", 403);
      if (c.kind !== "login" && (!u || c.u !== u || k.u !== u))
        fail("AUTH", 403);
      user = k.u;
      tx.push(
        sql(
          "update keys set counter=? where id=? and counter=?",
          v.authenticationInfo.newCounter,
          k.id,
          k.counter,
        ),
        guard("changes()=1"),
        clear,
      );
      if(c.kind==="verify-add"){
        const options=await registration(user), challenge=uuid();
        tx.push(sql("insert into challenges values(?,?,?, ?,1,?)",
          challenge,user,"register-extra",JSON.stringify({sid,challenge:options.challenge}),now+120));
        await db.batch(tx);
        return json({options,challenge});
      }
      if(c.kind==="verify-remove"){
        tx.push(sql("delete from keys where u=? and id=? and (select count(*) from keys where u=?)>1",
          user,proof.key,user),requireOne());
      }
    } else {
      let v = await verifyRegistrationResponse(opts).catch(() => null);
      if (!v?.verified) fail("AUTH", 403);
      let k = v.registrationInfo.credential;
      if (c.kind === "signup" && env.FF_EMP_MUTATIONS_PAUSED==="true")
        fail("EMP_MUTATIONS_PAUSED",503);
      if (c.kind === "signup")
        tx.push(
          sql(
            "insert into users(id,created,age,net,lang) values(?,?,1,?,?)",
            user,
            now,
            net,
            b.lang || "ja",
          ),
        );
      tx.push(
        sql(
          "insert into keys values(?,?,?,?)",
          k.id,
          user,
          JSON.stringify([...k.publicKey]),
          k.counter,
        ),
      );
    }
    if (c.kind === "erase") {
      tx.push(sql("delete from emp_hosts where u=?",u),
        sql("delete from emp_copies where owner=? or host=?",u,u),
        sql("delete from emp_heads where u=?",u),
        sql("delete from emp_segments where u=?",u));
      // Irreversible sign-out and erasure. No change to historical ledger rows.
      tx.push(
        sql(
          "update users set active=0,mode='idle',tags='',lang='',net=null,seen=0 where id=? and active=1",
          u,
        ),
        guard("changes()=1"),
        clear,
        sql(
          "update prompts set closed=1,body='',context='[]',tag='',expires=min(expires,?) where u=?",
          now,
          u,
        ),
        sql("update responses set body='' where u=?", u),
        sql("update dag_seed set q='',a='' where author=?", u),
        sql("delete from blocks where u=? or v=?", u, u),
        sql("delete from asker_icons where owner=?", u),
        sql("delete from daily_scratch where u=?", u),
        sql("delete from retired_stats where u=?", u),
        sql(
          "delete from context_plans where child in(select id from prompts where u=?)",
          u,
        ),
        sql(
          "delete from dag_paths where child in(select id from prompts where u=?)",
          u,
        ),
        sql(
          "delete from follow_context where child in(select id from prompts where u=?)",
          u,
        ),
        sql(
          `insert into movements select lower(hex(randomblob(16))),'esc:'||id,u,
          (select micro from emp_balance where account='esc:'||prompts.id),'refund',id,null,?,null from prompts
          where u=? and (select micro from emp_balance where account='esc:'||prompts.id)>0`,
          now,
          u,
        ),
        ...[
          "sessions",
          "challenges",
          "user_events",
          "idempotency_keys",
        ].map((table) => sql("delete from " + table + " where u=?", u)),
        sql(
          "insert into audit_logs(actor,action,at) values(?,'delete_account',?)",
          u,
          now,
        ),
      );
      // Only report credentials revoked by this committed transaction.
      tx.push(sql("update post_media set secret=null,expires=0 where u=? or p in(select id from prompts where u=?)",u,u));
      tx.push(sql("delete from keys where u=? returning id", u));
      const erased = await db.batch(tx);
      await cleanupMedia();
      return json({ deleted: true, revoked: erased.at(-1).results.map(k => k.id) }, 200, cookie("", 0));
    }
    let token = uuid() + uuid();
    tx.push(
      ...(change ? [
        sql("delete from challenges where u=?",user),
        sql("delete from sessions where u=?",user),
      ] : [sql("delete from sessions where id=?", sid)]),
      sql(
        "insert into sessions values(?,?,?)",
        await hash(token),
        user,
        now + 30 * day,
      ),
    );
    if (c.kind === "signup" && req.headers.get("X-NE3XS-UI") === "simple") {
      tx.push(
        sql("update users set seen=? where id=?", now, user),
        sql(
          "select id,coalesce((select v from config where k='premium'),0) premium from keys where u=?",
          user,
        ),
      );
      const registered = await db.batch(tx);
      const history = [];
      return json(
        {
          ok: true,
          starter: {
            boostPrices:capacity.prices,
            premium: registered.at(-1).results[0].premium,
            fee: 0,
            dailyFree: true,
            freeAt: 0,
            pressure,
            serverTime: Date.now(),
            local: await mac(secret, "local:" + user),
            tabScope: await mac(secret, "tabs:" + await hash(token)),
            prompts: [],
            replies: [],
            events: [],
            balance: 0,
            reserved: 0,
            transferUnlocked: false,
            history,
            keys: registered.at(-1).results.map((k) => k.id),
            mode: "ask",
            lang: b.lang || "ja",
            tags: "",
            cap: 3,
          },
        },
        200,
        cookie(token),
      );
    }
    if(change)tx.push(sql("select id from keys where u=?",user));
    const result=await db.batch(tx);
    return json(change?{ok:true,keys:result.at(-1).results.map(k=>k.id)}:{ok:true},200,cookie(token));
  }
  const access =
    "(prompts.u=? or (exists(select 1 from assignments where p=prompts.id and u=? and skip=0) and " +
    blocked +
    "))";
  const refund = (where, ...args) =>
    sql(
      "insert into movements select lower(hex(randomblob(16))),'esc:'||id,u," +
        escrow +
        ",'refund',id,null,?,null from prompts where (" +
        where +
        ") and " +
        escrow +
        ">0",
      now,
      ...args,
    );
  const open = "closed=0 and expires>unixepoch()";
  // Every retained quote must respect both directions of blocking, including legacy single pairs.
  const safeQuote = (
    child,
    recipient,
  ) => `not exists(select 1 from follow_routes f
    left join follow_context fc on fc.child=f.child
    join json_each(coalesce(fc.authors,json_array(f.preferred))) author
    join blocks bl on ((bl.u=author.value and bl.v=${recipient}) or (bl.v=author.value and bl.u=${recipient}))
    where f.child=${child})`;
  // First delivery remains ahead of fan-out. Protect old work, then rescue
  // near the end of a short visit, then give new arrivals a chance.
  // Internal setting only. Never outrank paid/urgent tiers. Ordinary
  // questions aged 60-119s go ahead of reciprocity within the fresh tier.
  const creditSeconds = [0,15,30,60].includes(env.waitCreditSeconds)
    ? env.waitCreditSeconds : null;
  // Uncorrelated language sets, evaluated once per statement. Re-evaluate
  // the current ceiling without resetting the original credit timestamp.
  const eligibleCredit = creditSeconds === null
    ? `((wc.earned>unixepoch()-10 and prompts.lang in (select lang from wait_pressure where seconds>=10))
        or (wc.earned>unixepoch()-20 and prompts.lang in (select lang from wait_pressure where seconds=20)))`
    : `wc.earned>unixepoch()-${creditSeconds}`;
  const unified = env.waitCreditSeconds === undefined || env.waitCreditSeconds === "unified";
  const race = unified ? firstDraw : waitRaceSQL;
  const lottery = unified || env.waitCreditSeconds === "weighted";
  const queueTier = (prefix = "") => lottery ?
    `case when prompts.kind!='adaptive' then 0 when prompts.created<=unixepoch()-1800 then -3
      when ${unified ? "" : "prompts.priority>0 or "}(prompts.created<=unixepoch()-420 and prompts.created>unixepoch()-540)
      then -2 else -1 end` :
    `case when ${prefix}kind!='adaptive' then 0 when ${prefix}created<=unixepoch()-1800 then -3 when ${prefix}priority>0 or (${prefix}created<=unixepoch()-420 and ${prefix}created>unixepoch()-540) then -2
      ${creditSeconds !== 0 ? `when ${prefix}created>unixepoch()-120 and ${prefix}created<=unixepoch()-60 then -1.75
      when ${prefix}created>unixepoch()-60 and exists(select 1 from wait_credit wc
        where wc.p=prompts.id and ${eligibleCredit}) then -1.5` : ""}
      when ${prefix}created>unixepoch()-120 then -1 else 0 end`;
  const queueOrder = lottery ? `${queueTier()},case when kind='adaptive' and created>unixepoch()-1800
    then ${race} else created-case priority when 2 then 300 when 1 then 120 else 0 end end,id` : `${queueTier()},created-case priority when 2 then 300 when 1 then 120 else 0 end,id`;
  // A four-digit HMAC prefix can collide. Keep the displayed format and
  // avoid reusing even a skipped person's alias. The UNIQUE pair remains
  // authoritative if two workers race to deliver the same prompt.
  const takenAliases =
    "(select json_group_array(alias) from assignments where p=prompts.id) aliases";
  function aliasFor(p) {
    const taken = new Set(p.aliases ? JSON.parse(p.aliases) : []);
    return async (person, digest) => {
      const subject = p.id + ":" + person;
      let signature = digest ?? (await mac(secret, subject));
      for (let trial = 0; trial < 16; trial++) {
        const alias = "Human #" + signature.slice(0, 4).toUpperCase();
        if (!taken.has(alias)) {
          taken.add(alias);
          return alias;
        }
        signature = await mac(secret, subject + ":" + (trial + 1));
      }
      fail("QUEUE_SATURATED", 429);
    };
  }
  // The cluster adapter supplies authenticated live IDs. Never accept IDs from a client.
  const liveIds=env.hub?.online;
  const presenceArg=()=>liveIds ? JSON.stringify([...liveIds]) : now-45;
  const present=(cutoff="?")=>liveIds
    ? "users.id in (select value from json_each(?))" : "seen>="+cutoff;
  const baseEligible = (seen, owner, lang, membership=present(seen)) =>
    `active=1 and mode='answer' and ${membership} and users.id!=${owner} and instr(','||lang||',',','||${lang}||',')>0 and not exists(select 1 from blocks where u=users.id and v=${owner}) and not exists(select 1 from blocks where v=users.id and u=${owner})`;
  const idle = baseEligible("?", "?", "?") + ` and cap>0 and not exists(select 1 ${openInbox})`;
  const eligible = baseEligible("?", "?", "?") + " and " + hasRoom;
  const matcher=env.hub?.matcher;
  const subset=ids=>matcher?JSON.stringify(ids.filter(id=>liveIds.has(id))):presenceArg();
  const shortlist = (p, fresh = false, width=matcher?.width??16, wave) => {
    // Fresh roots and account IDs are independent server-generated UUIDs. Seek
    // from the root ID, wrap once, then shuffle eligible peers before ranking.
    // Stream up to 128 IDs per requested peer for low-density languages.
    // Dense pools still stop at 16 eligible peers (64 on later waves).
    // A miss always falls back to the complete time-indexed pool.
    const probe = !liveIds && !matcher && !p.preferred && (fresh || p.kind==="adaptive");
    const widthNeeded=fresh ? 16 : 64;
    const pivot=probe && (fresh ? p.id : uuid());
    const columns = "id,tags,cap,seen,lang,active,mode";
    const seek = probe && `probe as not materialized (
        select * from (select ${columns} from users where id>=? order by id)
        union all
        select * from (select ${columns} from users where id<? order by id) limit ${128*widthNeeded}
      ), checked as not materialized (
        select id,tags,cap,seen,lang,${busy} busy from probe as users
        where ${baseEligible("?", "?", "?")}
          ${fresh?"":"and not exists(select 1 from assignments where u=users.id and p=?)"}
        limit -1 offset 0
      ), sample as (
        select * from checked where busy<cap limit case when
          exists(select 1 from users where mode='answer' and seen>=? limit 1 offset ${widthNeeded-1})
          then ${widthNeeded} else 0 end
      ), expand as materialized (
        select (select count(*) from sample)<${widthNeeded} required
      ),`;
    // OFFSET 0 streams inbox counts once. A zero LIMIT skips the entire
    // fallback scan on a hit. Never merge a partial sample into the fallback.
    return sql(
      "with " + (probe ? seek : "") +
      `pool as (select users.id,tags,cap,seen,lang,${busy} busy from ` +
        (matcher
          ? "json_each(?) as candidates cross join users on users.id=candidates.value where " +
            baseEligible("?", "?", "?", "1")
          : "users where " + baseEligible("?", "?", "?")) +
        (fresh
          ? " "
          : " and not exists(select 1 from assignments where u=users.id and p=?) ") +
        (p.preferred ? "and " + safeQuote("?", "users.id") : "") +
        (probe
          ? ` limit (select case when required then -1 else 0 end from expand) offset 0),
              shortlist as (select * from (
                select * from sample where not (select required from expand)
                union all select * from pool where busy<cap
              ) order by `
          : " limit -1 offset 0),shortlist as (select * from pool where busy<cap order by ") +
        (p.preferred ? "(id=?) desc," : "") +
        "random() limit " + (fresh ? 16 : 64) +
        ") " +
        `select id,tags,cap,seen,lang,live.signals, users.busy,
           coalesce(old.rated,0)+coalesce(live.rated,0) count,
           coalesce(old.total,0)+coalesce(live.total,0) total,
           coalesce(old.received,0)+coalesce(live.received,0) received,
           coalesce(old.answered,0)+coalesce(live.answered,0) answered
           from shortlist as users left join retired_stats old on old.u=users.id
           left join routing_stats live on live.u=users.id` +
      // An earlier item in this sweep can take long enough for a concurrent
      // direct dispatch to finish. LIMIT 0 bypasses both the sample and the
      // fallback without another round trip. INSERT still rechecks capacity.
      (wave ? ` limit case when exists(select 1 from assignments where p=? and skip=0 limit 1 offset ?)
        or exists(select 1 from responses where p=?) then 0 else -1 end` : ""),
      ...(probe ? [pivot,pivot,now-45,p.u,p.lang,p.u,p.u,...(fresh?[]:[p.id]),now-45] : []),
      matcher && width ? subset(matcher.pick(p,width)) : presenceArg(),
      p.u,
      p.lang,
      p.u,
      p.u,
      ...(fresh ? [] : [p.id]),
      ...(p.preferred ? [p.id, p.preferred] : []),
      ...(wave ? [p.id,wave-1,p.id] : []),
    );
  };
  async function dispatch(target = null, firstPass = false, direct = null) {
    // On global sweeps prove absence of supply once per repeated waiting
    // language in this SQL snapshot. A positive result never grants access:
    // blocks, quotes, skips and ownership remain prompt-specific.
    const pool = direct
      ? [direct]
      : await all(
          `
      with available_users as not materialized (
        select id,lang from users where mode='answer' and active=1 and ${present()} and ${hasRoom}
      ) ${target ? "" : `,
      repeated as materialized (
        select q.lang from waiting_first w cross join prompts q on q.id=w.pending
        where w.until_ts>unixepoch() group by q.lang having count(*)>1
      ), unavailable as materialized (
        select lang from repeated where lang is not null and not exists(
          select 1 from available_users a where instr(','||a.lang||',',','||repeated.lang||',')>0)
      )`}
      select id,u,kind,tag,lang,length(body)<=140 brief,(select preferred from follow_routes where child=prompts.id) preferred, case when kind!='adaptive' then n
        when created > ?-15 then 3 when created > ?-45 then 6
        when created<=unixepoch()-60 and ${pressure === 0 && !target ? "1" : "0"}=1 and not exists(select 1 from waiting_first where until_ts>unixepoch())
        and not exists(select 1 from follow_routes where child=prompts.id) and context='[]'
        and exists(select 1 from available_users spare where spare.id<>prompts.u
          and instr(','||spare.lang||',',','||prompts.lang||',')>0
          and not exists(select 1 from assignments where p=prompts.id and u=spare.id)
          and not exists(select 1 from blocks where (u=spare.id and v=prompts.u) or (v=spare.id and u=prompts.u))
          limit 1 offset 43) then 12 else 10 end as wave,
        (select count(*) from assignments where p=prompts.id and skip=0) as occupied, ${takenAliases}
      from prompts where ${open} and kind!='follow' ${target ? "and id=?" : "and lang not in (select lang from unavailable)"}
        and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id))
        and occupied < wave
        and (occupied=0 or not exists(select 1 from composing t join assignments i on i.p=t.p and i.u=t.u and i.skip=0
          where t.p=prompts.id and t.until_ts>unixepoch() and t.started>unixepoch()-7 and not exists(select 1 from blocks where (u=t.u and v=prompts.u) or (v=t.u and u=prompts.u))))
        ${
          target
            ? ""
            : `and exists(select 1 from available_users c where c.id<>prompts.u and instr(','||c.lang||',',','||prompts.lang||',')>0
          and ${safeQuote("prompts.id", "c.id")} and not exists(select 1 from assignments where p=prompts.id and u=c.id)
          and not exists(select 1 from blocks where (u=c.id and v=prompts.u) or (v=c.id and u=prompts.u)))`
        }
      order by (occupied=0) desc, ${queueOrder} limit 12`,
          presenceArg(),
          now,
          now,
          ...(target ? [target] : []),
        );
    for (const p of pool) {
      // Spread first deliveries across the backlog before adding more recipients.
      const queued = pool.some(
        (item) =>
          item.lang === p.lang && item.occupied === 0 && item.id !== p.id,
      );
      let wave =
        p.kind === "adaptive" && !p.preferred && (firstPass || queued)
          ? 1
          : p.wave;
      if(p.kind==="adaptive" && !p.preferred)wave=Math.min(wave,capacity.wave);
      if (p.occupied >= wave) continue;
      let slots = wave - p.occupied;
      let candidates =
        p.initialCandidates ?? (await shortlist(p,false,undefined,
          !target && !matcher && p.kind==="adaptive" ? wave : null).all()).results;
      if(matcher && (!candidates.length || (p.preferred && !candidates.some(c=>c.id===p.preferred)) || wave===12)){
        for(const width of [32,64,0]){
          if(width && (width<=matcher.width || width>=liveIds.size || wave===12))continue;
          candidates=(await shortlist(p,false,width).all()).results;
          if(candidates.length && wave!==12 && (!p.preferred || candidates.some(c=>c.id===p.preferred)))break;
        }
      }

      // Include the preferred respondent before sampling. Recheck capacity at insertion.
      // Two last chances only for a plain root with plenty of unused capacity.
      if (wave === 12 && p.kind === "adaptive" && candidates.length < 44) {
        wave = 10;
        if (p.occupied >= wave) continue;
        slots = wave - p.occupied;
      }
      let rookie = candidates.find((c) => c.count < 10);
      if (candidates.length >= 20)
        slots = Math.min(slots, Math.ceil(candidates.length / 4));
      const specialists = new Map();
      // Scope normalized tags to one shortlist, never across requests.
      const terms = new Map();
      const parts = (t) => {
        if (!terms.has(t)) terms.set(t, tokenize(t));
        return terms.get(t);
      };
      const predict=predictor(env.hub);
      const topics=new Set(p.tag.toLowerCase().split(/[,、 ]+/));
      for (const c of candidates) {
        const prediction=predict(c,p,now,parts);
        const f=prediction.f;
        c.prob =
          (f?.prob ?? 0.5) *
          (1 - (0.6 * c.busy) / c.cap) *
          (!liveIds && now - c.seen > 15 ? 0.65 : 1);
        c.specialty = f?.specialty;
        if (c.specialty)
          specialists.set(c.specialty, (specialists.get(c.specialty) || 0) + 1);
        c.rank =
          score(c, p.tag, parts) +
          0.62 * (c.prob - 0.5) +
          0.24 * (f?.skill || 0) +
          prediction.affinity;
        if(prediction.early)c.rank=rankEarly(c.rank,prediction.early,c.busy/c.cap);
      }
      // Soft reserve: never exclude a scarce expert if nobody else can help.
      for (const c of candidates)
        if (
          c.specialty &&
          !topics.has(c.specialty) &&
          specialists.get(c.specialty) <= 2 &&
          c.busy >= c.cap - 1
        )
          c.rank -= 0.38;
      if (
        rookie &&
        candidates.length > 1 &&
        (slots >= 3 || Math.random() < 0.15)
      )
        rookie.rank += 2;
      let tx = [];
      const aliasForUser = aliasFor(p);
      const rankedCandidates = candidates.sort(
        (a, b) =>
          Number(b.id === p.preferred) - Number(a.id === p.preferred) ||
          b.rank - a.rank,
      );
      // An established subscriber pool can outlast a brief registration
      // spike. Require both live subscriptions and a fresh, idle SQL sample.
      // This is a scheduling hint only. Each insertion still verifies access.
      const roomy=!pressure && !liveIds && direct && firstPass && !p.preferred &&
        (env.notices ?? env.feed)?.subscribers>=2048 &&
        rankedCandidates.length===16 && rankedCandidates.every(c=>c.lang===p.lang && !c.busy);
      const fan=pressure ? 1 : roomy ? 3 : capacity.fan;
      let firstCount=4;
      if(direct && firstPass && !p.preferred){
        const edges=rankedCandidates.slice(0,16);
        const picked=await enqueue(db.routingScope??db,{edges,priority:0,extra:p.extra&&!pressure,fan,
          question:p.id,lang:p.lang,
          promote:async(id,pending)=>{
            if(!p.extra||pressure||env.FF_EMP_MUTATIONS_PAUSED==="true"||(liveIds&&!liveIds.has(id)))return false;
            const res=await sql(claimPriority,await aliasForUser(id),movementId(),id,p.id,p.u,liveIds?1:0,0,pending).all();
            if(!res.results.length)return false;
            wakeAssignment(env, id);
            return true;
          }});
        if(!picked.length)continue;
        const order=picked.map(id=>edges.find(c=>c.id===id));
        // Keep reserves out of the planned wave, but do not discard them.
        // A stale plan must be recoverable without the next heartbeat.
        firstCount=order.length;
        const reserves=rankedCandidates.filter(c=>!picked.includes(c.id));
        rankedCandidates.splice(0,rankedCandidates.length,...order,...reserves);
      }
      // A sweep and a direct delivery can pick the same free reader.
      // Recheck current load across four candidates for a contested first slot.
      const firstSlot=firstPass || (!target && !matcher && !p.occupied &&
        p.kind==="adaptive" && !p.preferred && wave===1);
      const sorted = rankedCandidates.slice(
        0,
        firstSlot && p.kind === "adaptive" ? 4 : slots,
      );
      if (firstSlot && !p.preferred && wave === 1 && sorted.length) {
        // Contention fallback: one ordered, guarded INSERT, with no capacity
        // reservation between candidate scoring and commit.
        const signingKey = await routingKey(secret);
        const first=rankedCandidates.slice(0,firstCount);
        // A different worker can fill an idle inbox after planning. Only
        // require idle on the fast path if we still have fallback capacity.
        const preferIdle=direct && first.length<rankedCandidates.length && first.every(c=>!c.busy);
        // Array iterators visit the bounded retries appended on failure.
        const batches=[first];
        for(const [attempt,batch] of batches.entries()){
          const fast=preferIdle && !attempt;
          const ranked = await Promise.all(
            batch.map(async ({id}) => {
              const digest=await crypto.subtle.sign("HMAC",signingKey,enc.encode(p.id+":"+id));
              return [id,await aliasForUser(id,hex(digest))];
            }),
          );
          // A dense monolingual pool can serve two readers per fresh root.
          // Preserve first-offer priority for scarce, mixed or aging queues.
          const spare = fast && !pressure && !liveIds && ranked.length>1 &&
            rankedCandidates.length===16 &&
            rankedCandidates.every(c=>c.lang===p.lang) &&
            rankedCandidates.filter(c=>!c.busy).length>=12;
          const reserve=spare ? `case when not exists(
            select 1 from waiting_first w join prompts q on q.id=w.pending
              where w.until_ts>unixepoch() and q.created<=unixepoch()-5)
            and exists(select 1 from (select active,lang,cap from users
              where mode='answer' and seen>=unixepoch()-45 limit 192)
              where active=1 and lang=? and cap>0 limit 1 offset 127)
            then ${roomy?3:2} else 1 end` : "1";
          // A waiting asker may have pulled this root during scoring.
          // If the first wave has only askers, allow a single willing
          // responder in the remaining space. Never displace an invitation.
          const askRace=direct && p.kind==="adaptive"
            ? `when exists(select 1 from assignments where p=? and skip=0) then
                (select count(*)<3 and max(a.mode!='ask')=0 and count(t.u)=0
                  from assignments i cross join users a on a.id=i.u
                  left join composing t on t.p=i.p and t.u=i.u and t.until_ts>unixepoch()
                    and t.started>unixepoch()-7 and not exists(select 1 from blocks
                      where (u=t.u and v=?) or (v=t.u and u=?))
                  where i.p=? and i.skip=0)`
            : "";
          const assigned = await sql(
            `insert or ignore into assignments
          select ?,users.id,json_extract(c.value,'$[1]'),?,0
          from json_each(?) c cross join users where users.id=json_extract(c.value,'$[0]')
          and ${fast?idle:eligible}
          and not exists(select 1 from assignments where p=? and (${askRace?'':'skip=0 or '}u=users.id))
          and exists(select 1 from prompts where id=? and ${open}
            and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id)))
          order by ${fast?"":busy+","}c.key limit (case ${askRace} when exists(
            select 1 from waiting_first w join prompts q on q.id=w.pending
            where w.pending<>? and w.until_ts>unixepoch() and instr(?,','||q.lang||',')>0
          ) then ${reserve} else ? end) returning p,u`,
            p.id,
            now,
            JSON.stringify(ranked),
            subset(ranked.map(row=>row[0])),
            p.u,
            p.lang,
            p.u,
            p.u,
            p.id,
            p.id,
            ...(askRace?[p.id,p.u,p.u,p.id]:[]),
            p.id,
            ","+first.map(c=>c.lang).join(",")+",",
            ...(spare?[p.lang]:[]),
            // Fill the available parallel slots for a fresh question.
            direct && !attempt ? fan : 1,
          ).all();
          if (assigned.results.length) {
            // Always signal the first recipient immediately. During a burst
            // give each asker's first read priority over extra invitations.
            // An absent reader cannot hold them beyond the old stagger.
            const channel = env.notices ?? env.feed;
            const pace = roomy && !env.hub && channel?.localHint && env.defer &&
              (env.headroom ?? local).congested;
            for (const [i, row] of assigned.results.entries()) {
              if (i && pace && channel.afterFirst?.(p.id, p.u, row.u, i, env.defer))
                continue;
              wakeAssignment(env, row.u);
            }
            break;
          }
          if(attempt)continue;
          // A withdrawal can invalidate the entire shortlist. Probe current
          // supply once, then fall back to the original scored capacity. All
          // attempts recheck blocks, membership, skips, expiry and ownership.
          // Concurrent retries can see the same first free inbox. Give the
          // serialized writer several choices and have it take just one,
          // ordered by actual load at commit time.
          const spares=direct ? await all(`select id from users where ${preferIdle?idle:eligible}
            and not exists(select 1 from assignments where u=users.id and p=?) limit 8`,
            presenceArg(),p.u,p.lang,p.u,p.u,p.id) : [];
          if(spares.length)batches.push(spares);
          const tried=new Set(spares.map(c=>c.id));
          const remaining=rankedCandidates.slice(preferIdle?0:firstCount).filter(c=>!tried.has(c.id));
          if(remaining.length)batches.push(remaining);
        }
        continue;
      }
      for (const c of sorted) {
        const alias = await aliasForUser(c.id);
        tx.push(
          sql(
            "insert or ignore into assignments select ?,id,?,?,0 from users where id=? and " +
              eligible +
              (p.preferred ? " and " + safeQuote("?", "users.id") : "") +
              " and (select count(*) from assignments where p=? and skip=0)<? and exists(select 1 from prompts where id=? and " +
              open +
              " and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id)))",
            p.id,
            alias,
            now,
            c.id,
            subset([c.id]),
            p.u,
            p.lang,
            p.u,
            p.u,
            ...(p.preferred ? [p.id] : []),
            p.id,
            wave,
            p.id,
          ),
        );
      }
      if (tx.length) {
        const changes=await db.batch(tx);
        changes.forEach((r,i) => {
          if (r.meta?.changes ?? r.changes) wakeAssignment(env, sorted[i].id);
        });
      }
    }
  }
  // Pull one adaptive invitation while a visible, unanswered question is open.
  // The INSERT repeats all authorization and wave checks to handle concurrent tabs.
  async function offerWhileWaiting(root) {
    const source = (ranked = false) => `from users as viewer
      join prompts as own on own.id=? and own.u=viewer.id
      ${ranked ? "cross join json_each(?) pick cross join prompts on prompts.id=json_extract(pick.value,'$[0]')" : "cross join prompts"}
      where viewer.id=? and viewer.active=1 and viewer.mode='ask'
      and own.closed=0 and own.expires>unixepoch() and (own.created>unixepoch()-300 or not exists(select 1 from responses where p=own.id))
      and prompts.u<>viewer.id and prompts.closed=0 and prompts.expires>unixepoch()
      and prompts.kind='adaptive' and instr(','||viewer.lang||',',','||prompts.lang||',')>0
      and not exists(select 1 from responses where p=prompts.id)
      and (select count(*) from assignments where p=prompts.id and skip=0) <
       case when prompts.created>unixepoch()-15 then 3 when prompts.created>unixepoch()-45 then 6 else 10 end
      and not exists(select 1 from composing t join assignments i on i.p=t.p and i.u=t.u and i.skip=0 where t.p=prompts.id and t.until_ts>unixepoch() and t.started>unixepoch()-7 and not exists(select 1 from blocks where (u=t.u and v=prompts.u) or (v=t.u and u=prompts.u)))
      and not exists(select 1 from assignments where p=prompts.id and u=viewer.id)
      and not exists(select 1 from assignments a cross join prompts z on z.id=a.p
         where a.u=viewer.id and a.skip=0 and z.closed=0 and z.expires>unixepoch()
         and not exists(select 1 from responses r where r.p=a.p and (z.kind='adaptive' or r.u=a.u)))
      and not exists(select 1 from blocks where (u=viewer.id and v=prompts.u) or (v=viewer.id and u=prompts.u))
      and ${safeQuote("prompts.id", "viewer.id")}`;
    // Keep the shortlist diverse across concurrent readers. Rank by live
    // assignment coverage at insertion, when other offers are visible.
    const candidates = await all(
      `select prompts.id,prompts.tag,prompts.lang,length(prompts.body)<=140 brief,${takenAliases},
     exists(select 1 from follow_routes f where f.child=prompts.id and f.preferred=viewer.id) returningHere,
     ${queueTier("prompts.")} tier${lottery ? `,${race} race` : ""}
     ${source()} order by returningHere desc,tier,
      case when prompts.created<=unixepoch()-1800 then prompts.created end,
      ${lottery ? "race" : "case when prompts.created<=unixepoch()-120 then prompts.created end,random()"} limit 12`,
      root,
      u,
    );
    if (!candidates.length) return;
    if (candidates.length > 1) {
      const history = JSON.parse(
        (await one("select signals from routing_stats where u=?", u))
          ?.signals ?? "[]",
      );
      // Only break close ties within the existing language, safety and urgency tiers.
      const skipped = history.filter((h) => h[3]).slice(0, 2);
      const avoid =
        skipped.length === 2 && history.slice(0, 2).every((h) => h[3])
          ? new Set(skipped.flatMap((h) => tokenize(h[0])))
          : null;
      const starter = !history.some((h) => h[4]);
      for (const p of candidates)
        p.rank =
          score(
            {
              tags: me.tags,
              count: 0,
              total: 0,
              answered: 0,
              received: 0,
              busy: 0,
              cap: 1,
            },
            p.tag,
          ) +
          affinity(history, p.tag, p.lang, p.brief) +
          (p.brief ? (starter ? 0.06 : 0.015) : 0) -
          (avoid && tokenize(p.tag).some((k) => avoid.has(k)) ? 0.06 : 0);
      candidates.sort(
        (a, b) =>
          b.returningHere - a.returningHere ||
          a.tier - b.tier ||
          (a.tier === -3 ? 0 : lottery
            ? a.race / Math.exp(a.rank) - b.race / Math.exp(b.rank)
            : b.rank - a.rank),
      );
    }
    // Sign a bounded shortlist. Select exactly one still-eligible question
    // inside the write. Prefer fresh coverage within equal urgency, then
    // preserve the scored order. No participant IDs cross the wire.
    const key = await routingKey(secret);
    const choices = await Promise.all(
      candidates.map(async (p) => [
        p.id,
        await aliasFor(p)(
          u,
          hex(
            await crypto.subtle.sign("HMAC", key, enc.encode(p.id + ":" + u)),
          ),
        ),
        p.returningHere,
        p.tier,
      ]),
    );
    await sql(
      `insert or ignore into assignments select prompts.id,viewer.id,json_extract(pick.value,'$[1]'),?,0 ${source(true)}
       and not exists(select 1 from assignments a where a.p=prompts.id and a.alias=json_extract(pick.value,'$[1]'))
       order by json_extract(pick.value,'$[2]') desc,json_extract(pick.value,'$[3]'),
       case when json_extract(pick.value,'$[3]')=-3 then pick.key end,
       exists(select 1 from assignments ax join users au on au.id=ax.u
         where ax.p=prompts.id and ax.skip=0 and au.mode='ask'),
       exists(select 1 from waiting_first where pending=prompts.id) desc,
       (select count(*) from assignments ax where ax.p=prompts.id and ax.skip=0),pick.key limit 1`,
      now,
      root,
      JSON.stringify(choices),
      u,
    ).run();
  }
  const aged = me.created <= now - day;
  async function lookup(ids) {
    if (!ids.length) return new Map();
    const list = JSON.stringify([...new Set(ids)]);
    const rows = await all(
      "select r.id,r.u author,r.body a,p.body q from responses r join prompts p on p.id=r.p where r.id in(select value from json_each(?)) union all select id,author,a,q from dag_seed where id in(select value from json_each(?))",
      list,
      list,
    );
    return new Map(rows.map((r) => [r.id, r]));
  }
  function renderPath(refs, visible, map) {
    return JSON.stringify(
      visible.flatMap(([i, q, a]) => {
        const r = map.get(refs[i]);
        if (!r?.q || !r.a) fail("REFRESH_CONTEXT", 409);
        return [
          q === null ? r.q : r.q.slice(0, q - 1) + "…",
          a === null ? r.a : r.a.slice(0, a - 1) + "…",
        ];
      }),
    );
  }

  if (!post) {
    if(path==="context/path")fail("NOT_FOUND",404);
    if (path === "blocks") {
      const list = await all("select v from blocks where u=?", u);
      return json({
        blocks: await Promise.all(
          list.map(async (x) => ({
            blockRef: await mac(secret, "blocked:" + u + ":" + x.v),
          })),
        ),
      });
    }
    if (path !== "sync/events") fail("NOT_FOUND", 404);
    // Previously paused clients resume on the question screen, never in the responder pool.
    if (me.mode === "idle" && req.headers.get("X-NE3XS-UI") === "simple") {
      await sql(
        "update users set mode='ask',seen=0 where id=? and mode='idle'",
        u,
      ).run();
      me.mode = "ask";
      me.seen = 0;
    }
    env.watch?.(u,sid);
    env.inbox?.(env.notices || env.feed?.localHint || me.mode==="answer"?u:null);
    if(me.mode==="ask" && !pressure)env.arm?.(sid,u);

    // A socket will serialize its own frame. Avoid building an HTTP body and
    // parsing it back for an internal success. Errors use the normal handler.
    const frame=env.socketFrame ? data=>({ok:true,status:200,json:async()=>data}) : json;
    const waitFor = url.searchParams.get("wait");
    const waiting =
      me.mode === "ask" && id.safeParse(waitFor).success && pressure < 3;
    const working = url.searchParams.get("work") === "1";
    const ack = Number(url.searchParams.get("cursor")) || 0;
    // Separate routing cadence from the persistent presence timestamp.
    // Respect forced resets and updates by other devices.
    const pulseAt = (liveIds || me.seen) && env.stream?.lastSeen === me.seen
      ? Math.max(me.seen, env.stream.lastPulse || 0) : me.seen;
    // Do not move lastPulse on a skipped sweep. A normal tick remains due.
    // A confirmed, newly delivered prompt has already run dispatch. Anchor
    // its first sweep to the actual delivery read, not a rounded mode timestamp.
    const delivery=env.stream?.delivery;
    const recentDelivery=waiting && !working && !pressure && me.offerable===0 &&
      !ack && me.seen && delivery?.id===waitFor && delivery.owner===u &&
      Date.now()>=delivery.at && Date.now()-delivery.at<5000;
    let lostRenewal=false;
    let routedTick=(me.routed===1 || (me.routed===2 && me.emptyKeys)) &&
      !me.legacyQueue && !pressure && !ack;
    if(routedTick && me.seen<=now-10){
      // A racing assignment, reset or undelivered root cancels the shortcut.
      routedTick=!!await one(`update users set seen=? where id=? and active=1 and mode='answer'
        and seen=? and stream_rev=? and not exists(select 1 from waiting_first where until_ts>unixepoch())
        and not exists(select 1 from opinion_queue) returning id`,now,u,me.seen,me.stream_rev);
      lostRenewal=!routedTick;
    }
    const heartbeat = !recentDelivery && !routedTick &&
      pulseAt <= now - (me.mode === "answer" || waiting || working ? 5 : 15);
    // Only idle ask-mode reads can transfer a checkpoint after auth and quota checks.
    const tagHint=req.headers.get("X-NE3XS-Revision");
    const simple=me.mode==="ask" && !working && waitFor===null && !url.searchParams.has("typing");
    const checkpoint = env.stream || (simple && tagHint ? {} : null);
    const stamp =
      checkpoint &&
      JSON.stringify([
        sid,
        me.stream_rev,
        me.writing,
        me.mode,
        me.cap,
        me.tags,
        me.lang,
        me.erased,
        "v91",
        me.asked>now,
        me.premium,
        capacity.prices,
        aged,
        pressure,
      ]);
    if(simple && checkpoint && !heartbeat && !checkpoint.stamp && !checkpoint.refill){
      const point=await resume(secret,env.stream ? env.handoff : tagHint,now,ack,stamp);
      if(point) Object.assign(checkpoint,point);
    }
    if (
      !heartbeat &&
      checkpoint &&
      checkpoint.stamp === stamp &&
      checkpoint.waitFor === waitFor &&
      checkpoint.cursor === ack &&
      now < checkpoint.until
    ) {
      return frame({ unchanged: true, serverTime: Date.now() });
    }
    // The authenticated snapshot proves no queued work,
    // and no maintenance due. Only eligible for cursor zero, without work or typing.
    let noQuestions=false;
    if(heartbeat && me.quietPool && me.emptyKeys && !me.legacyQueue &&
       !liveIds && env.stream && !checkpoint.refill && !pressure &&
       (me.quietPool===1 || (pool && !pool.elect(now)))){
      // First loads still receive full state. Only reuse a matching checkpoint.
      // Compare and swap the lease so a concurrent mode reset wins.
      const fresh=me.seen>now-10;
      const renewed=fresh || (pool ? (await pool.submit(
        `update users set seen=? from batch b where users.id=json_extract(b.value,'$[0]')
        and active=1 and seen=json_extract(b.value,'$[1]') and mode=json_extract(b.value,'$[2]')
        and stream_rev=json_extract(b.value,'$[3]') returning id`,
        [now],u,[u,me.seen,me.mode,me.stream_rev])).results.length :
        await one(`update users set seen=? where id=? and active=1 and seen=? and mode=? and stream_rev=?
          and not exists(select 1 from prompts where closed=0 and expires>unixepoch()) returning seen`,
          now,u,me.seen,me.mode,me.stream_rev));
      lostRenewal=!renewed;
      if(renewed){
        noQuestions=true;
        checkpoint.lastSeen=fresh?me.seen:now;
        checkpoint.lastPulse=now;
        if(checkpoint.stamp===stamp && checkpoint.cursor===0 &&
           checkpoint.waitFor===null && checkpoint.emptyInbox===me.emptyKeys){
          checkpoint.until=now+5;
          return frame({unchanged:true,serverTime:Date.now()});
        }
      }
    }
    if (heartbeat && !noQuestions) {
      // Events invalidate full authorized snapshots. Other devices reconstruct from source.
      // Preserve the day boundary for daily_active without persisting heartbeats.
      const refreshSeen = liveIds
        ? Math.floor((me.seen+32400)/86400)!==Math.floor((now+32400)/86400)
        : !checkpoint || me.seen <= now - 10;
      const snapshot=refreshSeen ? [u,me.seen,me.mode,me.stream_rev] : null;
      const writes = [];
      if (Number.isSafeInteger(ack) && ack > 0)
        writes.push(
          sql(
            "delete from user_events where u=? and id<=? and at<=?",
            u,
            ack,
            now - 60,
          ),
        );
      // Sample only foreground activity, no keystrokes, no additional requests.
      if (working)
        writes.push(
          sql(
            `insert into daily_scratch(d,u,t)
        values(date(?,'unixepoch','+9 hours'),?,?) on conflict(d,u) do update
        set s=s+iif(excluded.t-t between 1 and 15,excluded.t-t,0), t=excluded.t
        where excluded.t>t`,
            now,
            u,
            now,
          ),
        );
      // Inspect the GC deadline and routing eligibility in the same read.
      // Only the conditional write can claim a sweep, even with concurrent workers.
      // Cache only the absence of unanswered roots. Compare the DB generation
      // inside this pulse, after any writes. A new prompt, response, reopen or
      // skip invalidates the proof (0039). Zero available people is not proof.
      const scope=db.routingScope??db;
      const probe=sql(`select
        coalesce((select v from config where k='gc'),0)<=? due,
        not exists(select 1 from prompts where ${open}) drained,
        (select v from config where k='market_epoch') epoch,
        case when (select v from config where k='market_epoch')=? then -1
        when exists(select 1 from prompts where ${open} and kind!='follow'
          and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id)))
        then (select count(*) from (select 1 from users where mode='answer'
          and ${present()} and active=1 limit 64)) else -1 end eligible`,
          now,coveredEpochs.get(scope)??null,presenceArg());
      let pulse;
      if(!usage && env.feed?.localHint && !env.hub && !pool && env.stream &&
         !working && !ack && !lostRenewal && env.socketActor===u){
        const actor=snapshot ? {id:u,snapshot,renewed:false} : null;
        pulse=await sharedPulse(db,env.defer,now,actor,probe);
        if(actor && !actor.renewed)lostRenewal=true;
      }else{
        if(snapshot)writes.unshift(sql(`update users set seen=? where id=? and active=1
          and seen=? and mode=? and stream_rev=? returning id`,now,...snapshot));
        const batch=await db.batch([...writes,probe]);
        if(snapshot && !batch[0].results.length)lostRenewal=true;
        const result=batch.at(-1);
        pulse={...result.results[0],size:result.meta?.size_after};
      }
      const {due,eligible,drained,epoch}=pulse;
      if(eligible===-1 && epoch)coveredEpochs.set(scope,epoch);
      noQuestions=!!drained;
      if (checkpoint) {
        checkpoint.lastPulse = lostRenewal ? 0 : now;
        checkpoint.lastSeen = refreshSeen && !lostRenewal ? now : me.seen;
      }
      if (due && await one("insert into config values('gc',?) on conflict(k) do update set v=excluded.v where v<=? returning v",now+900,now)) {
        await cleanupMedia();
        const usage = pulse.size ?? preflightSize ?? null;
        await db.batch([
          sql(
            "delete from daily_scratch where d<date(?,'unixepoch','+9 hours')",
            now - 3600,
          ),
          sql(
            "insert or replace into storage_checks values(1,?,?,?)",
            now,
            usage,
            usage == null
              ? null
              : ([90, 80, 70].find((x) => usage >= (10000000000 * x) / 100) ??
                  0),
          ),
          // Closed calendar months only. Roll-up and removal share the GC transaction.
          sql(
            `insert into owner_monthly(month_jst,active_days,responder_days,two_plus_days,three_plus_days,questions,answered,within_30s,within_60s,first_seconds,seconds,replies)
            select substr(day_jst,1,7),sum(dau),sum(responders),sum(two_plus),sum(three_plus),sum(questions),sum(answered),sum(within_30s),sum(within_60s),sum(first_seconds),sum(seconds),sum(replies)
            from owner_daily where day_jst<date(?,'unixepoch','+9 hours','start of month','-3 months') group by 1`,
            now,
          ),
          sql(
            "delete from owner_daily where day_jst<date(?,'unixepoch','+9 hours','start of month','-3 months')",
            now,
          ),
          sql("delete from composing where until_ts<=?", now),
          sql("delete from waiting_first where until_ts<=?", now),
          refund("closed=1 or expires<=?", now),
          sql(
            "delete from dag_paths where child in(select id from prompts where expires<?)",
            now - day,
          ),
          sql(
            "delete from dag_seed where id not in(select e.value from dag_paths d,json_each(d.refs) e)",
          ),
          sql(
            "update prompts set context='[]' where expires<? and context!='[]'",
            now - day,
          ),
          sql(
            "update prompts set body='' where expires<? and body!='' and id not in(select r.p from dag_paths d,json_each(d.refs) e join responses r on r.id=e.value)",
            now - day,
          ),
          sql(
            "update responses set body='' where body!='' and p in(select id from prompts where expires<?) and id not in(select e.value from dag_paths d,json_each(d.refs) e)",
            now - day,
          ),
          ...["sessions", "challenges", "limits"].map((t) =>
            sql("delete from " + t + " where expires<?", now),
          ),
          sql(
            "delete from follow_context where child in (select id from prompts where expires<?)",
            now - day,
          ),
          sql(
            "delete from context_plans where child in (select id from prompts where expires<?)",
            now - day,
          ),
          // Roll up only fully scrubbed, unreferenced threads, in the same atomic batch.
          sql(
            `insert into retirement select id from prompts where expires<? and body='' and not exists(select 1 from responses r where r.p=prompts.id and r.body!='') order by expires limit 500`,
            now - 2 * day,
          ),
          sql(`insert into retired_stats select a.u,count(r.rating),coalesce(sum(r.rating),0),count(distinct a.p),count(distinct r.p)
            from assignments a left join responses r on r.p=a.p and r.u=a.u where a.p in(select p from retirement) group by a.u
            on conflict(u) do update set rated=rated+excluded.rated,total=total+excluded.total,received=received+excluded.received,answered=answered+excluded.answered`),
          sql("delete from branches where child in(select p from retirement)"),
          sql("delete from responses where p in(select p from retirement)"),
          sql("delete from assignments where p in(select p from retirement)"),
          sql("delete from prompts where id in(select p from retirement)"),
          sql("delete from retirement"),
          sql("delete from support where at<=?", now - 30 * day),
          sql("delete from review_sessions where until_ts<=?", now),
          sql("delete from reports where at<=?", now - 30 * day),
          sql(
            "update users set net=null where net is not null and created<?",
            now - day,
          ),
          sql("delete from user_events where at<?", now - day),
          sql("delete from idempotency_keys where at<?", now - 2 * day),
        ]);
      }
      // Preserve global sweeps while avoiding a candidate scan on a drained queue.
      if (eligible>0) {
        // Coalesce redundant expansion sweeps; never throttle first delivery.
        const lease=eligible<64 || await one(`insert into config values('wave_lease',unixepoch()+1)
          on conflict(k) do update set v=excluded.v where config.v<=unixepoch()
          or exists(select 1 from waiting_first where until_ts>unixepoch()) returning v`);
        if(lease) await dispatch();
      }
    }
    // A confirmed first post and a switch to another unanswered prompt do not
    // wait for the next presence tick. Both use the same guarded offer path.
    if (
      waiting && me.offerable!==0 &&
      (heartbeat ||
        (env.stream && (env.stream.refill || env.stream.waitFor !== waitFor)) ||
        (!env.stream && req.headers.get("X-NE3XS-Offer") === "1"))
    )
      await offerWhileWaiting(waitFor);
    if (checkpoint) {checkpoint.refill=false;checkpoint.answered=false;}
    // A single guarded INSERT claims a pending request via opinion_claim.
    if (me.legacyQueue && heartbeat && !pressure && me.mode==="answer") {
      await sql(`update assignments set skip=1 where (p,u) in (
        select o.p,o.recipient from opinion_queue o join users v on v.id=o.recipient
        where o.deadline<=unixepoch() or v.active=0 or v.mode!='answer' or ${liveIds?"v.id not in (select value from json_each(?))":"v.seen<unixepoch()-45"}
      ) and skip=0 and not exists(select 1 from responses r where r.p=assignments.p and r.u=assignments.u)`,...(liveIds?[presenceArg()]:[])).run();
      const pool=`from opinion_queue o join prompts on prompts.id=o.p join users on users.id=?
        where o.recipient is null and prompts.closed=0 and prompts.expires>unixepoch()
        and ${baseEligible("?","prompts.u","prompts.lang").replace("||lang||","||users.lang||")} and ${hasRoom}
        and not exists(select 1 from assignments a where a.p=o.p and a.u=users.id)
        and not exists(select 1 from opinion_queue x where x.recipient=users.id)
        and ${safeQuote("prompts.id","users.id")}`;
      const pick=await one(`select prompts.id,${takenAliases} ${pool} order by o.requested limit 1`,u,presenceArg());
      if(pick) await sql(`insert or ignore into assignments select prompts.id,users.id,?,unixepoch(),0
        ${pool} and prompts.id=?`,await aliasFor(pick)(u),u,presenceArg(),pick.id).run();
    }
    // Count available people, not the number of messages they have sent.
    let target=1, extraSlots=0, marketMeasured=false;
    const calculateMarket=!pressure && capacity.goal>1 && me.mode==="answer";
    async function measureMarket(){
      marketMeasured=true;
      // A database-generated generation covers all workers. Never trust a client revision.
      const members=liveIds ? presenceArg() : null;
      const marketKey=JSON.stringify([me.marketEpoch,me.lang,members]);
      let sample=me.marketEpoch && markets.get(marketKey);
      if(!sample || sample.until<=now || (heartbeat && me.seen<now-45)){
        // Share only identical, versioned demand reads. Never share an
        // authorization result, a lease renewal or an unversioned sample.
        const share=!!me.marketEpoch && marketKey.length<8192 && sampling.size<64 &&
          !(heartbeat && me.seen<now-45);
        const key=share && JSON.stringify([marketKey,now]);
        const pending=share && sampling.get(key);
        // A caller can reuse a completed market snapshot, never another
        // request's unresolved D1 promise. Fall back to its own read on loss.
        if(pending){
          for(const ms of [2,4,8,16]){
            if(pending.done)break;
            await new Promise(resolve=>setTimeout(resolve,ms));
          }
        }
        const slot=share && !pending ? {} : null;
        if(slot)sampling.set(key,slot);
        let row=pending?.row;
        try{if(!row)[row]=await all(`with demand as materialized (
          select count(*) n from (select 1 from prompts where ${open}
          and kind='adaptive' and instr(','||?||',',','||lang||',')>0
          and not exists(select 1 from responses where p=prompts.id) limit 96))
          select n,case when n<96 and exists(select 1 from prompts where kind='adaptive'
            and closed=0 and expires>unixepoch() and context='[]' and exists(select 1 from responses where p=prompts.id))
          then (select count(*) from (select 1 from users where active=1 and mode='answer'
            and ${present()} and ${me.lang.includes(',')?"exists(select 1 from json_each(?) l where instr(','||users.lang||',',','||l.value||',')>0)":"instr(','||users.lang||',',','||?||',')>0"}
            and ${hasRoom} limit 96)) else 0 end free,
          (select v from config where k='market_epoch') epoch,
          (select min(expires) from prompts where closed=0 and expires>unixepoch()) expiry,
          ${liveIds?'null':"(select min(seen)+46 from users where mode='answer' and seen>=unixepoch()-45)"} lease
          from demand`,me.lang,members??now-45,me.lang.includes(',')?JSON.stringify(me.lang.split(',')):me.lang);
        }finally{
          if(slot){
            slot.row=row;
            slot.done=true;
            sampling.delete(key);
          }
        }
        sample={...row,until:Math.min(row.expiry??Infinity,row.lease??Infinity)};
        if(row.epoch && marketKey.length<8192){
          if(markets.size>=64)markets.delete(markets.keys().next().value);
          markets.set(JSON.stringify([row.epoch,me.lang,members]),sample);
        }
      }
      const demand=sample,free={n:sample.free};
      extraSlots=allocation(free.n,demand.n).extra;
      target=Math.min(capacity.goal,answerGoal(free.n,demand.n));
    }
    // Only a heartbeat may actually dispatch. Other reads need the market
    // only when a visible, open question has a second wave to display.
    const windows=[0,0,300,600,1200,1800];
    // The primary dispatch and the legacy queue have already run.
    // Limit only the optional attempt to add a new secondary assignment.
    if(calculateMarket && heartbeat && !noQuestions && scheduleExtra(env,now))
      await measureMarket();
    let seconds=windows[target];
    const extraUntil=target>1 ? `case when prompts.kind='adaptive'
      and prompts.context='[]' and not exists(select 1 from follow_routes where child=prompts.id)
      then (select min(at)+${seconds} from responses where p=prompts.id) end` : "null";
    // Only an idle viewer can pull a second-wave invitation. Recheck on write.
    if(heartbeat && target>1 && extraSlots>0){
      // Single-language candidates share a supply check; still recheck on INSERT.
      const single=!me.lang.includes(',');
      const available=`(select 1 from users where active=1 and mode='answer'
          and ${present()} and cap>0 and instr(','||users.lang||',',','||${single?'?':'prompts.lang'}||',')>0
          and not exists(select 1 ${openInbox}) and not exists(select 1 from assignments a join prompts z on z.id=a.p
            where a.u=users.id and a.skip=0 and z.closed=0 and z.expires>unixepoch()
            and a.at>=unixepoch()-45 and not exists(select 1 from responses r where r.p=a.p and r.u=a.u))
          limit 96)`;
      const demandCount=`(select count(*) from (select 1 from prompts d where d.closed=0 and d.expires>unixepoch()
            and d.lang=${single?'?':'prompts.lang'} and d.kind='adaptive' and not exists(select 1 from responses r where r.p=d.id) limit 96))`;
      // Need one more eligible responder than pending questions. SQLite
      // can stop at the first match when demand is zero. Correlated
      // multilingual demand cannot appear inside SQLite OFFSET.
      const gate=single
        ? `exists(select 1 from ${available} limit 1 offset ${demandCount})`
        : `(select count(*) from ${available}) > ${demandCount}`;
      const supplyArgs=single?[presenceArg(),me.lang,me.lang]:[presenceArg()];
      const guardExtra=`from prompts join users v on v.id=?
        where not exists(select 1 from opinion_queue where p=prompts.id) and v.active=1 and v.mode='answer' and v.cap>0 and prompts.u<>v.id
        and prompts.closed=0 and prompts.expires>unixepoch()
        and instr(','||v.lang||',',','||prompts.lang||',')>0
        and not exists(select 1 from blocks where (u=v.id and blocks.v=prompts.u) or (blocks.v=v.id and u=prompts.u))
        and not exists(select 1 from assignments where p=prompts.id and u=v.id)
        and not exists(select 1 from assignments a join prompts z on z.id=a.p where a.u=v.id
          and a.skip=0 and z.closed=0 and z.expires>unixepoch()
          and not exists(select 1 from responses r where r.p=a.p and r.u=v.id)
          and not exists(select 1 from responses r where r.p=a.p and r.at<unixepoch()-${seconds}))
        and not exists(select 1 from waiting_first wf join prompts pending on pending.id=wf.pending
          where wf.until_ts>unixepoch() and pending.lang=prompts.lang)
        and ${gate}
        and (${extraUntil})>unixepoch()
        and not exists(select 1 from assignments pending where pending.p=prompts.id and pending.skip=0
          and pending.at>unixepoch()-45 and not exists(select 1 from responses r where r.p=pending.p and r.u=pending.u)
          limit 1 offset ${target+1})`;
      const options=await all(`select prompts.id,prompts.tag,${takenAliases} ${guardExtra}
        order by ${unified ? (env.FF_EMP_MUTATIONS_PAUSED==="true" ? moreDraw.replace("then 0 else prompts.priority","or exists(select 1 from metered_extra where p=prompts.id) then 0 else prompts.priority") : fundedDraw) : "(select count(distinct u) from responses where p=prompts.id),prompts.created desc"} limit 8`,u,...supplyArgs);
      const best=options.sort((a,b)=>overlap(b.tag,me.tags)-overlap(a.tag,me.tags))[0];
      if(best)await sql(`insert or ignore into assignments select prompts.id,v.id,?,?,0
        ${guardExtra} and prompts.id=?`,await aliasFor(best)(u),now,u,...supplyArgs,best.id).run();
    }
    // Check the version again in the same read batch. Routing may have written
    // assignments since preflight; a mismatch discards the entire partial read.
    const rowScope=JSON.stringify([sid,u,me.erased,"content39"]);
    const base=env.stream ? env.stream.rows : env.arm && prior(sid,tagHint,now);
    let delta=changedRows(base,me,rowScope,now,true);
    // Time-sensitive inbox rows may not be reusable, even when EMP is.
    // Bind display data to this session, user and erasure epoch independently.
    const empScope=JSON.stringify([sid,u,me.erased,aged]);
    const prev=env.stream?.empView ?? base?.empView;
    const empChanges=changedRows(prev,me,empScope,now);
    const cached=empChanges && !empChanges.threads.size ? prev : null;
    const readState=async (delta,cached)=>{
      // No dispatch, offer, erasure, wallet change or other thread since
      // this authorized snapshot. The entire previously empty thread fits.
      const inline=ownerProjection && me.ownerRows && waiting && !heartbeat &&
        cached && delta?.ps.size===1 && delta.ps.has(waitFor) &&
        !delta.threads.size && delta.rs.size>0 && delta.rs.size<=4;
      const queries=inline ? null : snapshotQueries(u,now,ack,delta,cached,me,aged);
      let parts;
      if(inline){
        parts=ownerProjection.decode(JSON.parse(me.ownerRows));
      }else if(delta && delta.ps.size<=4 && !delta.threads.size && delta.rs.size<=4){
        // Same parameterized queries for both paths. A small delta fits one D1 row.
        const {args,columns,aliases,decode}=packSnapshot(queries);
        const result=await one("select "+columns.map((q,i)=>q+" as "+aliases[i]).join(","),...args);
        parts=decode(aliases.map(key=>JSON.parse(result[key])));
      }else{
        // Keep unbounded text rows separate. Pack only the bounded EMP
        // projection with the tail, in the same consistent batch.
        if(!cached){
          const [[wallet,...wa],[history,...ha],[tail,...ta]]=queries.splice(2);
          queries.push([`select
            (select json_array(balance,reserved,unlocked) from (${wallet})) w,
            (select json_group_array(json_array(kind,at,delta)) from (${history})) h,
            events,ids,valid from (${tail})`,...wa,...ha,...ta]);
        }
        parts=(await db.batch(queries.filter(Boolean).map(q=>sql(...q)))).map(row=>row.results);
        if(!cached){
          const [tail]=parts.pop();
          const [balance,reserved,unlocked]=JSON.parse(tail.w);
          parts.push([{balance,reserved,unlocked}],JSON.parse(tail.h).map(([kind,at,delta])=>({kind,at,delta})),[tail]);
        }
      }
      if(queries && !queries[0])parts.unshift([]);
      if(queries && !queries[1])parts.splice(1,0,[]);
      if(cached)parts.splice(2,0,[cached.wallet],cached.history);
      const [tail]=parts.pop();
      parts.push(JSON.parse(tail.events),JSON.parse(tail.ids),tail.valid?[1]:[]);
      return parts;
    };
    // A drained heartbeat cannot dispatch, and an empty zero-cursor account
    // has no acknowledged events to remove. Use the same auth-time snapshot.
    const empty=(!heartbeat || noQuestions) && !waiting && !me.legacyQueue && me.emptyKeys;
    if(empty)delta=null;
    if(env.stream)env.stream.emptyInbox=empty || null;
    let resultRows=empty ? [[],[],[{balance:0,reserved:0,unlocked:+aged}],[],[],JSON.parse(empty),[1]]
      : await readState(delta,cached);
    const raced=!empty && (delta||cached) && !resultRows[6].length;
    if(raced){
      delta=null;
      resultRows=await readState(null,null);
      if(env.stream)env.stream.stamp=null;
    }
    const [pRows,rRows,[wallet],history,events,keyRows]=resultRows;
    for(const p of pRows)if(p.covered)p._rank=0;
    const rows=mergeRows(base,delta,pRows,rRows);
    const saved=(env.stream||env.arm) && rowSnapshot(rows,rowScope,me.stream_rev,now);
    const empView=raced ? null : {scope:empScope,rev:me.stream_rev,until:cached?.until??now+30,wallet,history};
    if(saved)saved.empView=empView;
    if(env.stream)env.stream.empView=empView;
    if(saved && delta)saved.until=Math.min(saved.until,base.until);
    if(env.stream)env.stream.rows=saved;
    if(calculateMarket && !marketMeasured && rows.prompts.some(p=>
      p._wave && !p.extraUntil && p.covered && !p.closed && p.expires>now &&
      !p.mine && !rows.replies.some(r=>r.mine && r.p===p.id))){
      await measureMarket();
      seconds=windows[target];
    }
    const prompts=rows.prompts.map(({_pos,_rank,_wave,...p})=>{
      if(_wave && !p.extraUntil && target>1 && !rows.replies.some(r=>r.mine && r.p===p.id)){
        const [first]=JSON.parse(_wave);
        if(first!==null)p.extraUntil=first+seconds;
      }
      return p;
    });
    const replies=rows.replies.map(({id,p,body,media,mine,tipped})=>({id,p,body,media,mine,tipped}));
    for(const list of [prompts,replies])for(const row of list)if(!row.media)delete row.media;
    const paths = [];
    for (const p of prompts) {
      if(!p.reward||p.mine||p.closed||p.expires<=now||env.FF_EMP_MUTATIONS_PAUSED==="true")delete p.reward;
      if (me.writing && p.mine && p.id === waitFor && !p.covered)
        p.writing = true;
      if (p.rescue) p.rescue = bonus(p.rescue);
      if (p.dagRefs)
        paths.push([p, JSON.parse(p.dagRefs), JSON.parse(p.dagVisible)]);
      delete p.dagRefs;
      delete p.dagVisible;
    }
    const selected = await lookup(
      paths.flatMap(([, refs, v]) => v.map(([i]) => refs[i])),
    );
    for (const [p, refs, v] of paths) {
      // An erased quote must not prevent unrelated conversations from syncing.
      // Preserve pairs and realign pin indices after removing missing turns.
      const pins = JSON.parse(p.pinned || "[]"),
        kept = [],
        positions = [];
      for (const [index, entry] of v.entries()) {
        const r = selected.get(refs[entry[0]]);
        if (!r?.q || !r.a) {
          p.trimmed = 1;
          continue;
        }
        if (pins.includes(index)) positions.push(kept.length);
        kept.push(entry);
      }
      if (kept.length !== v.length) p.pinned = JSON.stringify(positions);
      p.context = renderPath(refs, kept, selected);
    }
    const [accountAlias,tabScope]=await Promise.all([
      mac(secret,"local:"+u),mac(secret,"tabs:"+sid),
    ]);
    const dailyFree=me.asked<=now && wallet.balance<QUESTION_EMP*M;
    const state = {
      premium: me.premium,
      boostPrices: capacity.prices,
      // Explicit zero/false also clear old values on merged socket patches.
      fee: dailyFree ? 0 : QUESTION_EMP,
      dailyFree,
      freeAt: me.asked>now ? me.asked : 0,
      pressure,
      serverTime: Date.now(),
      local: accountAlias,
      tabScope,
      prompts,
      replies,
      events,
      balance: wallet.balance,
      reserved: wallet.reserved,
      transferUnlocked: !!wallet.unlocked,
      history,
      keys: keyRows,
      mode: me.mode,

      lang: me.lang,
      tags: me.tags,
      cap: me.cap,
    };
    if(env.watch && env.hub?.profile){
      const count=prompts.filter(p=>!p.mine && !p.closed && !p.covered && p.expires>now && !replies.some(r=>r.mine && r.p===p.id)).length;
      env.hub.profile(u,{mode:me.mode,lang:me.lang,tags:me.tags,busy:count,cap:me.cap});
    }
    if (checkpoint) {
      // Reuse only with matching cursor, authorization stamp and live TTL.
      checkpoint.stamp = events.length < 100 ? stamp : null;
      if(env.stream && waiting && checkpoint.waitFor!==waitFor &&
         prompts.some(p=>p.id===waitFor && p.mine && p.delivered && !p.closed &&
           !p.covered && p.kind==="adaptive" && p.created>=now-1)){
        checkpoint.delivery={id:waitFor,owner:u,at:Date.now()};
      }
      checkpoint.waitFor = waitFor;
      checkpoint.cursor = events.at(-1)?.id || ack;
      checkpoint.until = Math.min(
        now + (env.arm && simple ? 7 : 5),
        ...prompts.map((p) => (p.expires > now ? p.expires : p.expires + day)),
      );
    }
    // Keep the existing proof across unchanged replies, replace it on
    // every new snapshot, including replies after scheduled maintenance.
    if(env.stream)forgetQuiet(env.stream);
    if (env.stream && env.socketActor===u && env.feed?.localHint && !env.hub &&
        !pool && !usage && !watching && !ack && !working && !composing && !raced && !lostRenewal)
      rememberQuiet(env.stream,sid,me,state,now);
    if (req.headers.has("X-NE3XS-Revision")) {
      const tag = await hash(
        JSON.stringify({ ...state, serverTime: 0, events: [] }),
      );

      if (!events.length && tagHint.split(".",1)[0] === tag)
        return json({ unchanged: true, serverTime: state.serverTime });
      const revision=simple && !env.stream && checkpoint ? await issue(secret,tag,checkpoint,now) : tag;
      if(env.arm && !env.stream){
        if(saved)saved.writing=!!me.writing;
        retain(sid,revision,saved,now);
        if(delta && req.headers.get("X-NE3XS-Patch")==="1"){
          // Only unchanged, authorized rows retain object identity in mergeRows.
          const compact=(kind)=>{
            const index=new Map(base[kind].map((r,i)=>[r,i]));
            return rows[kind].map((r,i)=>index.get(r)??state[kind][i]);
          };
          return json({...state,revision,patch:true,
            prompts:me.writing||base.writing?prompts:compact("prompts"),replies:compact("replies")});
        }
      }
      return json({ ...state, revision });
    }
    return frame(state);
  }
  if (path === "logout") {
    await sql("delete from sessions where id=?", sid).run();
    return json({}, 200, cookie("", 0));
  }
  const key = id.parse(req.headers.get("Idempotency-Key")),
    h = writeHash ?? (await hash(path + JSON.stringify(b)));
  const receipt = raw => {
    const value=JSON.parse(raw);
    return json(path==="reply"?{ok:value.ok,id:value.id}:value);
  };
  const replay = async () => {
    let old = await one(
      "select h,result from idempotency_keys where u=? and k=?",
      u,
      key,
    );
    if (old && old.h !== h) fail("KEY_CONFLICT", 409);
    return old ? receipt(old.result) : null;
  };
  if (previous) {
    if (previous.h !== h) fail("KEY_CONFLICT", 409);
    return receipt(previous.result);
  }
  // Preserve receipts for old retries, but never create another branch or charge.
  if(path==="rate" || path==="opinion")fail("NOT_FOUND",404);
  if(path==="prompt" && (b.context.length || b.follow || b.parent || b.plan || b.inherit ||
      b.ultra || b.bounty || b.kind!=="adaptive" || (b.goal && b.goal!=="speed")))fail("INVALID_INPUT");
  if(path==="reply" && b.ask)fail("INVALID_INPUT");
  if(path==="tip" && b.amount!==1)fail("INVALID_INPUT");
  let viewedUser,refillCheck;
  let result = { ok: true },
    direct = null,
    tx = [];
  if (
    env.FF_EMP_MUTATIONS_PAUSED === "true" &&
    (["viewed","tip", "release", "rate", "close"].includes(path) ||
      (path === "prompt" && (me.asked || b.goal==="metered" || quote(b) + b.bounty > 0)))
  )
    fail("EMP_MUTATIONS_PAUSED", 503);
  const event = (v, p) =>
    sql("insert into user_events(u,p,at) values(?,?,?)", v, p, now);
  if (path === "mode") {
    // Legacy clients may still send cap. The new UI starts with three slots,
    // expanding only for responders who already handle multiple questions.
    const capacity =
      b.cap ??
      (b.mode === "answer"
        ? Math.min(
            5,
            3 +
              Math.floor(
                (
                  await one(
                    "select count(distinct p) n from responses where u=? and at>?",
                    u,
                    now - 900,
                  )
                ).n / 3,
              ),
          )
        : 3);
    tx.push(
      sql(
        "update users set mode=?,lang=?,tags=?,cap=?,seen=? where id=?",
        b.mode,
        b.lang.join(","),
        b.tags,
        capacity,
        b.mode==="ask" ? now : 0,
        u,
      ),
    );
  }
  if (path === "release" || b.bounty) {
    if (!aged && !(await one("select 1 where " + earnedSQL, u)))
      fail("TRANSFER_LOCKED", 403);
  }
  if (path === "prompt") {
    const p = (result.id = uuid());
    let cost = quote(b);
    if (pressure >= 3) fail("BUDGET_PAUSE", 429);
    const standard=!b.priority && b.days===1;
    const fee=b.fee??0;
    if (fee!==0 && fee!==QUESTION_EMP) fail("PRICE_CHANGED",409);
    // Recheck the free standard quote inside the debit transaction.
    // An expired free slot alone is insufficient: the balance must also be low.
    if (fee && standard && me.asked<=now)
      tx.push(sql("insert into guards select 1,0 where coalesce((select micro from emp_balance where account=?),0)<?",u,QUESTION_EMP*M));
    if (!fee) {
      if (!standard) fail("PRICE_CHANGED",409);
      if (me.asked>now) return json({error:"PRICE_CHANGED",freeAt:me.asked},409);
      // The slot serializes first use too. remember_question retains first
      // use in this same transaction, even after the slot expires.
      // D1 batch rechecks the actual balance and serializes competing claims.
      // This slot is independent of closure, prompt retention and paid questions.
      tx.push(sql(`insert into limits(k,n,expires)
        select ?,1,unixepoch()+86400 where
        coalesce((select micro from emp_balance where account=?),0)<?
        on conflict(k) do update set expires=excluded.expires where limits.expires<=unixepoch()`,
        u+":free-question",u,QUESTION_EMP*M),requireOne());
    }
    if (b.priority && b.kind==="adaptive" && (!b.goal || b.goal==="speed")) {
      const base=[0,2,5][b.priority], live=capacity.prices[b.priority];
      if(live>(b.boostFee??base))fail("PRICE_CHANGED",409);
      cost-=base;
    }

    // Reserve only explicitly authorized additional rewards. An unused
    // priority fee never increases the number of sponsored recipients.
    const baseSpend=fee+cost+(b.priority?1:0);
    const extra=(b.maxSpend??baseSpend)-baseSpend;
    if(extra<0)fail("PRICE_CHANGED",409);
    if(extra){
      if(env.FF_EMP_MUTATIONS_PAUSED==="true")fail("EMP_MUTATIONS_PAUSED",503);
      if(!aged && !(await one("select 1 where "+earnedSQL,u)))fail("TRANSFER_LOCKED",403);
    }
    const size =
      preflightSize ??
      (await sql("select 1 as ready").all()).meta?.size_after ??
      0;
    const fill = size / 10000000000;
    const n = 10;
    // The queue_ceiling trigger guards the actual INSERT, including races.
    // The immutable fields and initial wave are already known. Authorization,
    // capacity, closure and early stop are rechecked inside each INSERT.
    result.created = now;
    result.expires =
      now + (fill >= 0.7 && b.days === 1 ? day / 2 : b.days * day);
    direct = {
      id: p,
      u,
      kind: b.kind,
      lang: b.lang,
      tag: b.tag,
      brief: +([...b.body].length <= 140),

      occupied: 0,
      wave: b.kind === "adaptive" ? 3 : n,
    };
    tx.push(
      sql(
        "insert into prompts values(?,?,?,?,?,?,?,?,?,?,?,0)",
        p,
        u,
        b.body,
        "[]",
        b.lang,
        b.tag,
        b.kind,
        n,
        0,
        now,
        result.expires,
      ),
    );

    // A single insert records independent ledger legs in the same batch
    // as the prompt. The balance trigger validates each debit in order.
    const debits=[];
    if(fee)debits.push(["sink",fee,"question"]);
    if(cost)debits.push(["sink",cost,"utility"]);
    if(extra)debits.push(["esc:"+p,extra,"reserve"]);
    if(debits.length)tx.push(sql(
      "insert into movements values "+debits.map(()=>"(?,?,?,?,?,?,null,?,?)").join(","),
      ...debits.flatMap(([dst,amount,kind])=>[movementId(),u,dst,amount*M,kind,p,now,u])
    ));

    // The policy applies only to new questions. The marker lives at
    // least as long as the question is eligible for a view reward.
    tx.push(sql("insert into limits values(?,3,?)","award:"+p,result.expires));
    // Socket senders already receive the prompt ID. stream_ask also
    // invalidates the owner snapshot on every device. Preserve HTTP events.
    if(!env.inbox)tx.push(event(u,p));
  }
  if(views){
    const authors=JSON.parse(me.viewTarget??"[]");
    if(authors.length!==views.length)fail("FORBIDDEN",403);
    // Reuse every eligibility predicate and the partial unique index for each row.
    tx.push(sql(creditBatch,JSON.stringify(views.map(r=>[r,movementId()])),u));
  } else if (b.p || b.r) {
    const view=path==="viewed" && me.viewTarget ? JSON.parse(me.viewTarget) : null;
    if(path==="viewed" && (!view || (view.p!==u && view.r!==u)))fail("NOT_FOUND",404);
    let r = view ? {id:b.r,u:view.r} : b.r ? await one("select * from responses where id=?", b.r) : null;
    if (b.r && (!r || (b.p && r.p !== b.p))) fail("NOT_FOUND", 404);
    let p = view ? {u:view.p} :
      path === "reply"
        ? replyParent
        : await one(
            "select * from prompts where id=? and " + access,
            b.p || r.p,
            u,
            u,
            u,
            u,
          );
    if (!p) fail("NOT_FOUND", 404);
    let owner = p.u === u;
    if (!owner && r && r.u !== u) fail("NOT_FOUND", 404);
    if(path==="viewed"){
      if(!owner || !r || r.u===u)fail("FORBIDDEN",403);
      tx.push(sql(credit,movementId(),r.id,u));
      viewedUser=r.u;
    } else if (["report", "block"].includes(path)) {
      let target = owner ? r?.u : p.u;
      if (!target || target === u) fail("INVALID_TARGET");
      const reportId = uuid();
      if (path === "report")
        tx.push(
          sql(
            "insert into audit_logs(actor,action,ref,at) values(?,'report',?,?)",
            u,
            reportId,
            now,
          ),
        );
      tx.push(
        path === "block"
          ? sql("insert or ignore into blocks values(?,?)", u, target)
          : sql(
              "insert into reports values(?,?,?,?,?,?,0)",
              reportId,
              u,
              target,
              b.reason,
              owner ? r.body : p.body,
              now,
            ),
      );

    } else if (path === "skip" || path === "reply") {
      if (owner) fail("FORBIDDEN", 403);
      if (path === "skip") {
        // A skipped root can re-enter waiting_first, but cannot refill this
        // person's slot. Only check other roots. The receipt precedes the batch.
        if (me.mode === "answer") refillCheck = tx.length + 1;
        tx.push(
          sql(`update assignments set skip=1 where p=? and u=?
            returning exists(select 1 from waiting_first
              where until_ts>unixepoch() and pending<>?) pending`, p.id, u, p.id),
          sql("update users set seen=0 where id=? and mode='ask'", u),
        );
      } else {
        result.id = uuid();

        tx.push(
          sql(
            "insert into responses select ?,?,?,?, ?,null,? from prompts where id=? and " +
              open +
              " and " +
              access +
              " and not exists(select 1 from opinion_queue where p=prompts.id and recipient=? and deadline<=unixepoch())" +
              " and not exists(select 1 from responses where p=? and u=?)",
            result.id,
            p.id,
            u,
            b.body,
            now,
            b.ask,
            p.id,
            u,
            u,
            u,
            u,
            u,
            p.id,
            u,

          ),
          requireOne(),
          // After the guarded response, read the queue flag in the event write.
          sql("insert into user_events(u,p,at) values(?,?,?) returning exists(select 1 from waiting_first where until_ts>unixepoch()) pending",p.u,p.id,now),
        );
        refillCheck=tx.length; // One receipt will be prepended before batch execution.
        // Same atomic batch as the response. First voice is free, then
        // charge once per new voice. Never queue arrears for unfunded replies.
        if (env.FF_EMP_MUTATIONS_PAUSED!=="true") {
          // Only the recipient bound at priority settlement can redeem the original debit.
          if(p.reward)tx.push(sql(
            `insert into movements select ?,'sink',o.recipient,o.micro,'priority_bonus',o.p,r.id,r.at,null
             from priority_offers o join responses r on r.id=? and r.p=o.p and r.u=o.recipient
             where o.p=? and o.recipient=?`,movementId(),result.id,p.id,u));
          // A metered contract can only be created atomically with its legacy prompt.
          if (p.metered) {
          // Whole micro-EMP only. The rate is server-controlled, never a request field.
          const share = [0,500000,800000,900000].includes(env.extraShareMicro)
            ? env.extraShareMicro : extraUnit.share;
          tx.push(sql(
          `insert into movements
           select ?,prompts.u,'sink',?,'utility',prompts.id,?,?,prompts.u
           from metered_extra m join prompts on prompts.id=m.p
           where m.p=? and prompts.u<>?
             and exists(select 1 from responses where p=m.p and u<>?)
             and not exists(select 1 from responses where p=m.p and u=? and id<>?)
             and ${funded}`,
          movementId(),extraUnit.price-share,result.id,now,p.id,u,u,u,result.id));
          if (share) tx.push(sql(
            `insert into movements select ?,src,?,?,'extra_share',p,r,at,src
             from movements where kind='utility' and r=? and r is not null`,
            movementId(),u,share,result.id));
          }
        }

      }
    } else {
      if (!owner) fail("FORBIDDEN", 403);
      if (path === "close")
        tx.push(
          sql("update prompts set closed=1 where id=?", p.id),
          refund("id=?", p.id),
        );
      else {
        let v = r.u;
        tx.push(
          guard(
            "exists(select 1 from users where id=? and active=1) and not exists(select 1 from blocks where (u=? and v=?) or (v=? and u=?))",
            v,
            u,
            v,
            u,
            v,
          ),
          clear,
        );
        if(path==="tip")tx.push(guard("not exists(select 1 from movements where kind='tip' and src=? and r=?)",u,r.id),clear);
        {
          if (me.created > now - 7 * day)
            tx.push(
              guard(
                "coalesce((select sum(amount) from movements where issuer=? and dst=? and kind in ('tip','release','extra_reward') and at>?),0)+?<=50000000",
                u,
                v,
                now - day,
                b.amount * M,
              ),
              clear,
            );
          if (path === "release")
            tx.push(guard("not exists(select 1 from limits where k=?)","award:"+p.id),clear);
          if (path === "release")
            tx.push(
              guard(
                "exists(select 1 from prompts where id=? and " + open + ")",
                p.id,
              ),
              clear,
            );
          tx.push(
            move(
              path === "tip" ? u : "esc:" + p.id,
              v,
              b.amount * M,
              path,
              p.id,
              r.id,
            ),
          );
        }
        tx.push(event(v, p.id));
      }
    }
  }
  if (b.bundle && (path==="prompt" || path==="reply")) {
    const parent = path==="prompt" ? result.id : b.p;
    tx.push(sql(`update post_media set post=?,p=?,expires=min(unixepoch()+86400,(select expires from prompts where id=?))
      where token=? and u=? and post is null and expires>unixepoch() and secret is not null`,
      result.id,parent,parent,b.bundle,u),requireOne());
  }
  // Record the actual number of new awards, including zero, atomically.
  // A duplicate receipt still rolls back the complete batch before replay.
  if(path==="viewed"){
    tx.push(sql(`insert into idempotency_keys values(?,?,?,
      json_object('ok',json('true'),'awarded',changes()),?) returning result`,u,key,h,now));
  } else tx.unshift(
    sql(
      "insert into idempotency_keys values(?,?,?,?,?)",
      u,
      key,
      h,
      JSON.stringify(result),
      now,
    ),
  );
  // Replies and skips both release capacity. Check inside the write batch,
  // then run the ordered lookup only if a first delivery could be pending.
  let pending = false;
  const refill = () =>
    sql(
      // Always start with undelivered IDs, even on a database without planner stats.
      `select id from waiting_first cross join prompts on prompts.id=waiting_first.pending
        where until_ts>unixepoch() and ${open}
        and kind='adaptive' and not exists(select 1 from assignments where p=prompts.id and skip=0)
        and not exists(select 1 from responses where p=prompts.id)
        and u<>? and instr(','||?||',',','||lang||',')>0
        and not exists(select 1 from assignments where p=prompts.id and u=?)
        and ${safeQuote("prompts.id", "?")}
        and ${blocked}
        order by ${queueOrder} limit 1`,
      u,
      me.lang,
      u,
      u,
      u,
      u,
      u,
    );
  // A just-inserted adaptive root cannot have an assignment in its own
  // transaction. Read its shortlist in that same trip. All safety checks
  // (including fresh capacity and blocks) still run on the guarded insert.
  const preselect =
    path === "prompt" && direct?.kind === "adaptive" && !direct.preferred;
  if (preselect) tx.push(shortlist(direct,true,16));
  try {
    const saved = await db.batch(tx);
    if(path==="viewed")result=JSON.parse(saved.at(-1).results[0].result);
    if(views)for(const {dst} of saved[0].results) wakeUpdate(env, dst);
    if(viewedUser && result.awarded){
      wakeUpdate(env, viewedUser);
    }
    if (preselect) {
      direct.extra=!!b.priority;
      direct.initialCandidates=saved.at(-1).results;
    }
    if (refillCheck !== undefined) pending = !!saved[refillCheck]?.results[0]?.pending;
  } catch (e) {
    let saved = await replay();
    if (saved) return saved;
    if(path==="prompt" && String(e).includes("ok=1"))fail("PRICE_CHANGED",409);

    throw e;
  }
  // Already committed. A later sync retries if immediate delivery fails.
  if (path === "prompt")
    await dispatch(result.id, true, direct).catch(() =>
      console.warn("First delivery deferred"),
    );
  if (path === "reply") wakeUpdate(env, replyParent.u, result.id);
  if (path === "skip")
    await dispatch(b.p).catch(() => console.warn("Redispatch deferred"));
  if (pending) {
    try {
      const next = await refill().first();
      if (next) await dispatch(next.id, true);
    } catch {
      console.warn("Queue delivery deferred");
    }
  }
  return json(result);
}
