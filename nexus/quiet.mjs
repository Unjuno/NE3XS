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
