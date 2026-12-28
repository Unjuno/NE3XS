// A shortcut is eligible only after an authenticated, empty answer screen.
// Never issue a snapshot or content from a cached authorization.
import { measuredBudget } from "./economy.mjs";
import { sampleSync } from "./sync-metrics.mjs";
import { local } from "./headroom.mjs";

// Shared with the regular sweep. Only a DB generation match can reuse it.
export const coveredEpochs = new WeakMap();
const tickets = new WeakMap(),
  windows = new WeakMap();
export function forgetQuiet(stream) {
  tickets.delete(stream);
}

export function rememberQuiet(stream, sid, me, state, now) {
  if (
    me.mode !== "answer" ||
    me.asked ||
    me.legacyQueue ||
    state.prompts.length ||
    state.replies.length ||
    state.events.length ||
    state.history.length ||
    state.balance ||
    state.reserved ||
    !stream.stamp
  )
    return;
  // Passkey registration itself advances stream_rev. Compare the revision
  // seen by this socket. Key/EMP/content changes advance it. Profile edits
  // and event cursors have independent checks.
  const signature =
    me.id + JSON.stringify([me.stream_rev, me.lang, me.tags, me.cap]);
  if (signature.length > 512) return;
  tickets.set(stream, {
    sid,
    actor: me.id,
    signature,
    premium: me.premium,
    erased: me.erased,
    pressure: state.pressure,
    seen: Math.max(me.seen, stream.lastSeen || 0),
    rev: me.stream_rev,
    until: me.created + 86400 > now ? me.created + 86400 : Infinity,
  });
}

// Expired presence does not imply expired authentication. A new validated
// read can renew an old timestamp, but a zero reset or unserved root must
// still go through normal routing. Never count the gap as active time.
const admission = `insert into limits
  select a.id||?,1,? from json_each(?) q
  cross join sessions s on s.id=q.key
  cross join users a on a.id=s.u
  where a.active=1 and a.mode='answer' and a.seen>0
    and s.expires>unixepoch() and s.expires>?
    and q.value=a.id||json_array(a.stream_rev,a.lang,a.tags,a.cap)
    and not exists(select 1 from user_events where u=a.id)
    and coalesce((select v from config where k='premium'),0)=?
    and coalesce((select v from config where k='erasure_epoch'),0)=?
    and (select v from config where k='gc')>unixepoch()
    and not exists(select 1 from opinion_queue)
    and not exists(select 1 from waiting_first where until_ts>unixepoch())
    and ((select v from config where k='market_epoch')=? or
      not exists(select 1 from prompts where closed=0 and expires>unixepoch()
      and (?=0 or (kind!='follow' and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id))))))
  on conflict(k) do update set n=n+1 where n<90 returning k,n`;

async function flush(scope, group, db) {
  // Only data crosses contexts. Each caller sends on its own socket.
  if (windows.get(scope) === group) windows.delete(scope);
  const { slots, now, pressure, premium, erased } = group;
  // Measure shared SQL once per sampled batch, never once per follower.
  const metrics = Math.random() < 0.01 ? sampleSync(db, "ws") : null;
  if (metrics) db = metrics.DB;
  try {
    const at = Date.now(),
      minute = Math.floor(now / 60);
    if (Math.floor(at / 60000) !== minute) return;
    if (group.sample) {
      const date = new Date(at);
      const usage = await db
        .prepare("select hits from request_meter where month=?")
        .bind(date.toISOString().slice(0, 7))
        .all();
      const level = measuredBudget(
        usage.results[0]?.hits ?? 0,
        usage.meta?.size_after ?? 0,
        date,
      );
      // Less pressure can open secondary routing. The stop level also
      // belongs to the full handler. For a rise to 1 or 2 the existing
      // checks are at least as strict as those at the new level.
      if (level < pressure || level >= 3) return;
      if (level !== pressure) group.level = level;
    }
    const suffix = ":r" + minute;
    const { results } = await db
      .prepare(admission)
      .bind(
        suffix,
        now + 120,
        JSON.stringify(group.input),
        Math.max(now, Math.floor(at / 1000)),
        premium,
        erased,
        group.firstOnly ? (coveredEpochs.get(scope) ?? null) : null,
        +group.firstOnly,
      )
      .all();
    const seen = Object.create(null),
      prune = [];
    let renew = false;
    for (const row of results) {
      const actor = row.k.slice(0, -suffix.length);
      const slot = slots.get(actor);
      if (!slot || slot.ok) throw Error("unexpected read admission");
      slot.ok = true;
      if (slot.ticket.seen <= now - 10) {
        seen[actor] = slot.ticket.rev;
        renew = true;
      }
      if (row.n === 1) prune.push(actor);
    }
    if (renew) {
      // Renew admitted responders only. Never restore a reset or a concurrent
      // mode change or retry an ambiguous quota debit.
      const touched = await db
        .prepare(
          `update users not indexed set seen=? where rowid in
        (select a.rowid from json_each(?) q cross join users a on a.id=q.key and a.stream_rev=q.value) and seen>0
        and seen<=?-10 and active=1 and mode='answer' returning id`,
        )
        .bind(now, JSON.stringify(seen), now)
        .all();
      for (const row of touched.results) slots.get(row.id).ticket.seen = now;
    }
    if (prune.length) {
      try {
        await db
          .prepare(
            `delete from limits where k in (
          select value||? from json_each(?)) and expires<unixepoch()`,
          )
          .bind(":r" + (minute - 3), JSON.stringify(prune))
          .run();
      } catch {
        /* the ordinary GC handles missed deletes */
      }
    }
    group.checked = group.sample ? at : 0;
  } catch {
    group.failed = true;
  } finally {
    for (const slot of slots.values()) slot.wake();
    if (metrics)
      console.info(
        "NE3XS sync",
        JSON.stringify({ ...metrics.report(), quietReaders: slots.size }),
      );
  }
}

export async function quietRead(env, stream, sample) {
  const ticket = tickets.get(stream);
  if (
    !ticket ||
    ticket.actor !== env.socketActor ||
    stream.refill ||
    !stream.stamp ||
    ticket.pressure !== env.pressure ||
    env.pressure >= 3
  )
    return false;
  const now = Math.floor(Date.now() / 1000);
  if (now >= ticket.until) return false;
  const pulseAt =
    stream.lastSeen === ticket.seen
      ? Math.max(ticket.seen, stream.lastPulse || 0)
      : ticket.seen;
  const db = env.DB,
    scope = db.routingScope ?? db,
    monitor = env.headroom ?? local;
  const { sid, actor, signature, pressure, premium, erased } = ticket;
  monitor.enter();
  try {
    let group = windows.get(scope);
    if (
      !group ||
      group.now !== now ||
      group.slots.size >= 192 ||
      group.bytes + signature.length > 48000 ||
      group.pressure !== pressure ||
      group.premium !== premium ||
      group.erased !== erased ||
      group.slots.has(actor) ||
      Object.hasOwn(group.input, sid)
    ) {
      group = {
        now,
        pressure,
        premium,
        erased,
        slots: new Map(),
        input: Object.create(null),
        firstOnly: true,
        bytes: 0,
      };
      windows.set(scope, group);
      const job = new Promise((resolve) => setTimeout(resolve, 1)).then(() =>
        flush(scope, group, db),
      );
      env.defer?.(job);
    }
    if (monitor.read().goal > 1 && !pressure) group.firstOnly = false;
    if (sample) group.sample = true;
    group.input[sid] = signature;
    group.bytes += signature.length + 72;
    const slot = { ticket };
    group.slots.set(actor, slot);
    let timer;
    try {
      await new Promise((resolve, reject) => {
        slot.wake = resolve;
        timer = setTimeout(() => reject(Error("read window expired")), 6000);
      });
    } finally {
      clearTimeout(timer);
    }
    if (group.failed) throw Error("read window failed");
    if (!slot.ok) return false;
    // A read before the normal heartbeat must not postpone routing.
    if (pulseAt <= now - 5) {
      stream.lastSeen = ticket.seen;
      stream.lastPulse = now;
      stream.until = now + 5;
    }
    if (group.level !== undefined) {
      ticket.pressure = group.level;
      // Force ordinary metadata comparison when leaving this fast path.
      stream.stamp = "quiet";
      return { checked: group.checked, pressure: group.level };
    }
    return group.checked || true;
  } finally {
    monitor.leave();
  }
}

// Opt-in, bounded checks for empty responder screens. They never read
// content, advance presence, acknowledge events or debit quota.
const watchers = new WeakMap();
// One DB snapshot for the global checks, generation and membership. A
// missing generation (including schema 0045) always executes the full join.
// CASE is lazy. Only the sealed group's unchanged, unexpired members can
// skip the join. Normal reads, quotas and routing never rely on this proof.
const checkQuiet = `select
    (select v from config where k='gc')>unixepoch()
    and coalesce((select v from config where k='premium'),0)=?
    and coalesce((select v from config where k='erasure_epoch'),0)=?
    and not exists(select 1 from opinion_queue)
    and not exists(select 1 from waiting_first where until_ts>unixepoch())
    and ((select v from config where k='market_epoch')=? or
      not exists(select 1 from prompts where closed=0 and expires>unixepoch()
      and (?=0 or (kind!='follow' and (kind!='adaptive' or not exists(select 1 from responses where p=prompts.id)))))) clear,
    epoch,
    case when epoch=? and ?>unixepoch() then null else (
      select json_array(min(s.expires),group_concat(case when
        typeof(s.expires)!='integer' or s.expires<=unixepoch() or a.id is null
        or a.active is not 1 or a.mode is not 'answer' or (a.seen>0) is not 1
        or q.value!=a.id||json_array(a.stream_rev,a.lang,a.tags,a.cap)
        or exists(select 1 from user_events where u=a.id)
        then q.key end))
      from json_each(?) q
      left join sessions s on s.id=q.key
      left join users a on a.id=s.u
    ) end membership
    from (select (select v from config where k='quiet_epoch') epoch)`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function probe(scope, group, db, monitor) {
  try {
    for (let i = 1; i <= 4; i++) {
      const due = group.start + 3900 * i;
      await wait(Math.max(1, due - Date.now()));
      if (watchers.get(scope) === group) watchers.delete(scope);
      if (!group.slots.size || Date.now() - due > 750) return;
      const firstOnly = group.pressure > 0 || monitor.read().goal === 1;
      // Membership is sealed before the first SQL read. After that it can
      // only shrink. Stale IDs in this private argument are harmless until
      // the next rebuild, since delivery iterates the live slots only.
      if (group.count !== group.slots.size) {
        const input = Object.create(null);
        for (const [sid, slot] of group.slots) input[sid] = slot.signature;
        group.payload = JSON.stringify(input);
        group.count = group.slots.size;
      }
      const at = Date.now();
      const result = await db
        .prepare(checkQuiet)
        .bind(
          group.premium,
          group.erased,
          firstOnly ? (coveredEpochs.get(scope) ?? null) : null,
          +firstOnly,
          group.epoch ?? null,
          group.expires ?? 0,
          group.payload,
        )
        .first();
      if (!result || Date.now() - due > 900) return;
      let changed;
      if (result.membership !== null) {
        const [expires, ids] = JSON.parse(result.membership);
        group.epoch = result.epoch;
        group.expires = Number.isSafeInteger(expires) ? expires : 0;
        changed = ids;
      } else if (!group.epoch || result.epoch !== group.epoch) return;
      for (const id of changed?.split(",") ?? []) {
        const slot = group.slots.get(id);
        if (slot) {
          group.slots.delete(id);
          slot.wake(0);
        }
      }
      if (!result.clear) return;
      for (const [sid, slot] of group.slots) {
        const deadline = Math.min(at + 5000, slot.end);
        if (deadline <= Date.now() || deadline <= slot.start + 5000) {
          group.slots.delete(sid);
          continue;
        }
        slot.wake(deadline - slot.start);
      }
    }
  } catch {
    /* No grant on error. The normal poll remains scheduled. */
  } finally {
    if (watchers.get(scope) === group) watchers.delete(scope);
    group.slots.clear();
    group.payload = null;
  }
}
export function watchQuiet(env, stream, checked, send) {
  const ticket = tickets.get(stream);
  if (
    !ticket ||
    !env.defer ||
    ticket.actor !== env.socketActor ||
    ticket.pressure !== env.pressure ||
    env.pressure >= 3 ||
    !stream.stamp ||
    stream.refill ||
    !env.feed?.localHint ||
    env.hub ||
    env.syncPool
  )
    return;
  const start = Date.now();
  const end = Math.min(
    start + 20000,
    (ticket.seen + 35) * 1000,
    checked + 60000,
    ticket.until * 1000,
  );
  if (end <= start + 5000) return;
  const db = env.DB,
    scope = db.routingScope ?? db;
  const { sid, signature, premium, erased, pressure } = ticket;
  let group = watchers.get(scope);
  if (
    !group ||
    group.start + 100 < start ||
    group.slots.size >= 256 ||
    group.slots.has(sid) ||
    group.bytes + signature.length > 48000 ||
    group.premium !== premium ||
    group.erased !== erased ||
    group.pressure !== pressure
  ) {
    group = { start, slots: new Map(), bytes: 0, premium, erased, pressure };
    watchers.set(scope, group);
    try {
      env.defer(probe(scope, group, db, env.headroom ?? local));
    } catch {
      watchers.delete(scope);
      return;
    }
  }
  const slot = { start, end, signature };
  group.slots.set(sid, slot);
  group.bytes += signature.length + 72;
  let active = true;
  function cancel() {
    active = false;
    if (group.slots.get(sid) === slot) group.slots.delete(sid);
  }
  // Sending stays inside the socket owner's request context.
  function listen() {
    new Promise((resolve) => {
      slot.wake = resolve;
    }).then((offset) => {
      if (!active) return;
      try {
        send(offset);
        if (offset) listen();
      } catch {
        cancel();
      }
    });
  }
  listen();
  return cancel;
}
