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

// Conservative upper bound on dispatch() in api.mjs. A full wave cannot
// expand before its next age threshold. Cover the entire hint lifetime,
// including integer-second boundaries. Never cache this time-limited result
// as an empty market epoch. A skipped recipient frees a slot immediately.
const needsWave = (lookahead) => `(select count(*) from assignments
    where p=prompts.id and skip=0) < case
    when created>unixepoch()-${15-lookahead} then 3
    when created>unixepoch()-${45-lookahead} then 6
    when created>unixepoch()-${60-lookahead} then 10 else 12 end`;
const actionable = (extended, lookahead) =>
  `(kind!='follow' and (kind!='adaptive' or
    (not exists(select 1 from responses where p=prompts.id)
    ${extended ? "and " + needsWave(lookahead) : ""})))`;
// For a real read only, the regular handler would lose the same wave lease
// if at least 64 active responders exist and no first delivery is pending.
// Never use a one-second lease to justify an asynchronous five-second hint.
const leased = `((select v from config where k='wave_lease')>unixepoch()
    and exists(select 1 from users where mode='answer' and active=1
      and seen>=unixepoch()-45 limit 1 offset 63))`;

// Expired presence does not imply expired authentication. A new validated
// read can renew an old timestamp, but a zero reset or unserved root must
// still go through normal routing. Never count the gap as active time.
const admissionSQL = (extended) => `insert into limits
  select a.id||?,1,? from json_each(?) q
  cross join sessions s on s.id=q.key
  cross join users a on a.id=s.u
  where a.active=1 and a.mode='answer' and a.seen>0
    and s.expires>unixepoch() and s.expires>?${extended ? "+32 and typeof(s.expires)='integer'" : ""}
    and q.value=a.id||json_array(a.stream_rev,a.lang,a.tags,a.cap)
    and not exists(select 1 from user_events where u=a.id)
    and coalesce((select v from config where k='premium'),0)=?
    and coalesce((select v from config where k='erasure_epoch'),0)=?
    and (select v from config where k='gc')>unixepoch()
    and not exists(select 1 from opinion_queue)
    and not exists(select 1 from waiting_first where until_ts>unixepoch())
    and ((select v from config where k='market_epoch')=? or
      ${extended ? "(?=1 and "+leased+") or" : ""}
      not exists(select 1 from prompts where closed=0 and expires>unixepoch()
      and (?=0 or ${actionable(extended, 0)})))
  on conflict(k) do update set n=n+1 where n<90 returning k,n${extended ? ",(select v from config where k='quiet_epoch') epoch" : ""}`;
const admission = admissionSQL(false);
// Read the generation in the same statement as the authenticated debit.
const extendedAdmission = admissionSQL(true);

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
      .prepare(group.extended ? extendedAdmission : admission)
      .bind(
        suffix,
        now + 120,
        JSON.stringify(group.input),
        Math.max(now, Math.floor(at / 1000)),
        premium,
        erased,
        group.firstOnly ? (coveredEpochs.get(scope) ?? null) : null,
        ...(group.extended ? [+group.firstOnly] : []),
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
      if (group.extended && row.epoch) {
        slot.ticket.epoch = row.epoch;
        slot.ticket.validUntil = now + 32;
      }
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
    group.finished = true;
    if (group.complete) {
      clearTimeout(group.alarm);
      group.complete();
      group.alarm = group.complete = group.localDone = null;
    }
    if (metrics)
      console.info(
        "NE3XS sync",
        JSON.stringify({ ...metrics.report(), quietReaders: slots.size }),
      );
  }
}

// Optional second-wave discovery is expensive when a whole empty room
// polls together. As for the existing HTTP burst policy, keep one ordinary
// volunteer per 64 checks while saturated. Pick a fresh position to avoid
// permanently excluding the same people. Every unanswered root, assignment,
// change and queued offer still invalidates the negative read for everyone.
const traffic = new WeakMap();
function burst(scope, now, count) {
  let window = traffic.get(scope);
  if (!window) {
    window = { second: now, count: 0, until: 0, pos: 0 };
    traffic.set(scope, window);
  }
  if (window.second !== now) {
    window.second = now;
    window.count = 0;
  }
  window.count += count;
  if (window.count >= 256) window.until = now + 5;
  return window.until > now ? window : null;
}

function selectVolunteer(window) {
  if (!window.pos) window.pick = Math.floor(Math.random() * 64);
  const chosen = window.pos === window.pick;
  window.pos = (window.pos + 1) % 64;
  return chosen;
}

// Also cover ordinary post-reply/refill reads. Otherwise each automatic
// reply can initiate another scan while the empty readers are throttled.
// Do not change thresholds, prices or eligibility of existing offers.
export function scheduleExtra(env, now) {
  if (
    !env.stream ||
    env.hub ||
    !env.feed?.localHint ||
    !(env.feed.subscribers >= 2048)
  )
    return true;
  const window = burst(env.DB.routingScope ?? env.DB, now, 1);
  if (!window) return true;
  const ticket = tickets.get(env.stream);
  if (ticket?.volunteerUntil >= now) {
    delete ticket.volunteerUntil;
    return true;
  }
  return selectVolunteer(window);
}

export async function quietRead(env, stream, sample, extended = false) {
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
    const busy =
      extended && env.feed?.subscribers >= 2048 && burst(scope, now, 1);
    if (busy && !pressure && monitor.read().goal > 1 && selectVolunteer(busy)) {
      ticket.volunteerUntil = now + 1;
      return false;
    }
    let group = windows.get(scope);
    if (
      !group ||
      group.now !== now ||
      group.extended !== extended ||
      group.slots.size >= 192 ||
      group.bytes + signature.length > 48000 ||
      group.pressure !== pressure ||
      group.premium !== premium ||
      group.erased !== erased ||
      group.slots.has(actor) ||
      Object.hasOwn(group.input, sid)
    ) {
      group = {
        extended,
        now,
        pressure,
        premium,
        erased,
        runTag: env.runTag,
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
    if (monitor.read().goal > 1 && !pressure && !busy) group.firstOnly = false;
    if (sample) group.sample = true;
    group.input[sid] = signature;
    group.bytes += signature.length + 72;
    const slot = { ticket };
    group.slots.set(actor, slot);
    // Only sockets owned by this exact execution may share a promise.
    // The SQL leader owns one alarm and never calls another request's
    // resolver. Foreign executions poll the plain fields below.
    if (env.runTag && env.runTag === group.runTag) {
      group.localDone ??= new Promise((resolve, reject) => {
        group.complete = resolve;
        group.alarm = setTimeout(() => reject(Error("read window expired")), 6000);
      });
      await group.localDone;
    }
    const limit = Date.now() + 6000;
    for (let ms = 3; !group.finished; ms = Math.min(ms * 2, 32)) {
      if (Date.now() >= limit) throw Error("read window expired");
      await wait(ms);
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
const checkSQL = (extended) => `select
    (select v from config where k='gc')>unixepoch()
    and coalesce((select v from config where k='premium'),0)=?
    and coalesce((select v from config where k='erasure_epoch'),0)=?
    and not exists(select 1 from opinion_queue)
    and not exists(select 1 from waiting_first where until_ts>unixepoch())
    and ((select v from config where k='market_epoch')=? or
      not exists(select 1 from prompts where closed=0 and expires>unixepoch()
      and (?=0 or ${actionable(extended, 5)}))) clear,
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
const checkQuiet = checkSQL(false), checkExtended = checkSQL(true);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Coalesce only the payload-free generation query for already sealed v2
// groups. Remove the window before starting SQL. A later probe can never
// reuse an older snapshot, even while that query is still in flight.
// Independent upgrade requests normally own one group each. Keep the
// original direct query in that case, without collection or timeout timers.
const generations = new WeakMap(), activeProbes = new WeakMap();
function checkGeneration(scope, group, market, firstOnly, at, due, query) {
  const { runTag, pressure, premium, erased, epoch, expires } = group;
  if (!(activeProbes.get(runTag) > 1)) return query(null);
  const open = generations.get(scope);
  if (
    open && open.runTag === runTag && open.at <= at && at <= open.at + 1 &&
    open.count < 32 && open.pressure === pressure &&
    open.premium === premium && open.erased === erased &&
    open.market === market && open.firstOnly === firstOnly && open.epoch === epoch
  ) {
    open.count++;
    open.expires = Math.min(open.expires, expires);
    open.until = Math.min(open.until, due + 900);
    return open.job;
  }
  const batch = {
    runTag, pressure, premium, erased, epoch, expires, market, firstOnly,
    at, until: due + 900, count: 1,
  };
  generations.set(scope, batch);
  batch.job = (async () => {
    try {
      await wait(1);
    } finally {
      if (generations.get(scope) === batch) generations.delete(scope);
    }
    const left = batch.until - Date.now();
    if (left <= 0) return null;
    let alarm;
    try {
      return await Promise.race([
        query(null, batch.expires),
        new Promise((resolve) => {
          alarm = setTimeout(() => resolve(null), left);
        }),
      ]);
    } finally {
      clearTimeout(alarm);
    }
  })();
  return batch.job;
}

async function probe(scope, group, db, monitor) {
  const owner = group.extended && group.runTag;
  if (owner) activeProbes.set(owner, (activeProbes.get(owner) ?? 0) + 1);
  try {
    // Leave room for a real read before the last proof ages out.
    const interval = group.extended ? 4000 : 3900;
    for (let i = 1; i <= (group.extended ? 6 : 4); i++) {
      const due = group.start + interval * i;
      await wait(Math.max(1, due - Date.now()));
      if (watchers.get(scope) === group) watchers.delete(scope);
      if (!group.slots.size || Date.now() - due > 750) return;
      const firstOnly =
        group.pressure > 0 ||
        monitor.read().goal === 1 ||
        (group.large &&
          !!burst(scope, Math.floor(Date.now() / 1000), group.slots.size));
      // Membership is sealed before the first SQL read. After that it can
      // only shrink. Stale IDs in this private argument are harmless until
      // the next rebuild, since delivery iterates the live slots only.
      const at = Date.now();
      const market = firstOnly ? (coveredEpochs.get(scope) ?? null) : null;
      const query = (payload, expires = group.expires ?? 0) =>
        db
          .prepare(group.extended ? checkExtended : checkQuiet)
          .bind(
            group.premium,
            group.erased,
            market,
            +firstOnly,
            group.epoch ?? null,
            expires,
            payload,
          )
          .first();
      // NULL input is only a generation test. Never treat an empty JOIN
      // as proof of membership. Repeat with the full list on a mismatch.
      let result;
      if (group.extended && group.epoch && group.expires * 1000 > at) {
        result = await checkGeneration(scope, group, market, firstOnly, at, due, query);
        if (!result || Date.now() - due > 900) return;
        if (result.membership !== null) result = null;
      }
      if (!result) {
        if (group.count !== group.slots.size) {
          const input = Object.create(null);
          for (const [sid, slot] of group.slots) input[sid] = slot.signature;
          group.payload = JSON.stringify(input);
          group.count = group.slots.size;
        }
        result = await query(group.payload);
      }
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
          if (slot.local) slot.local(0);
          else slot.pending = 0;
        }
      }
      if (!result.clear) return;
      for (const [sid, slot] of group.slots) {
        const deadline = Math.min(at + 5000, slot.end);
        if (deadline <= Date.now() || deadline <= slot.start + 5000) {
          group.slots.delete(sid);
          continue;
        }
        if (slot.local) slot.local(deadline - slot.start);
        else slot.pending = deadline - slot.start;
      }
    }
  } catch {
    /* No grant on error. The normal poll remains scheduled. */
  } finally {
    if (owner) {
      const remaining = activeProbes.get(owner) - 1;
      if (remaining) activeProbes.set(owner, remaining);
      else activeProbes.delete(owner);
    }
    if (watchers.get(scope) === group) watchers.delete(scope);
    group.finished = true;
    group.slots.clear();
    group.payload = null;
  }
}
export function watchQuiet(env, stream, checked, send, extended = false) {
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
    start + (extended ? 28000 : 20000),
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
    group.extended !== extended ||
    group.start + 100 < start ||
    group.slots.size >= 256 ||
    group.slots.has(sid) ||
    group.bytes + signature.length > 48000 ||
    group.premium !== premium ||
    group.erased !== erased ||
    group.pressure !== pressure
  ) {
    group = {
      start,
      slots: new Map(),
      bytes: 0,
      premium,
      erased,
      pressure,
      extended,
    };
    group.runTag = env.runTag;
    group.large = extended && env.feed.subscribers >= 2048;
    if (extended && ticket.epoch) {
      group.epoch = ticket.epoch;
      group.expires = ticket.validUntil;
    }
    watchers.set(scope, group);
    try {
      env.defer(probe(scope, group, db, env.headroom ?? local));
    } catch {
      watchers.delete(scope);
      return;
    }
  }
  if (group.epoch) {
    if (group.epoch !== ticket.epoch) group.epoch = null;
    else group.expires = Math.min(group.expires, ticket.validUntil);
  }
  const slot = { start, end, signature };
  group.slots.set(sid, slot);
  group.bytes += signature.length + 72;
  // Resolve no promises from another request. A socket-local timer
  // reads the group's plain result just after each scheduled SQL check.
  // Never deliver a late grant or carry it into the following cycle.
  if (env.runTag && env.runTag === group.runTag) {
    slot.local = (offset) => {
      try {
        send(offset);
      } catch {
        group.slots.delete(sid);
      }
    };
    return () => {
      if (group.slots.get(sid) === slot) group.slots.delete(sid);
    };
  }
  const interval = extended ? 4000 : 3900;
  let due = group.start + interval;
  let timer = setTimeout(poll, Math.max(1, due + 40 - Date.now()));
  function cancel() {
    clearTimeout(timer);
    if (group.slots.get(sid) === slot) group.slots.delete(sid);
  }
  function poll() {
    const now = Date.now();
    const offset = slot.pending;
    if (offset !== undefined) {
      slot.pending = undefined;
      if (offset && (now >= start + offset || now > due + 1000))
        return cancel();
      try {
        send(offset);
      } catch {
        return cancel();
      }
      if (!offset || group.finished) return;
      due += interval;
      timer = setTimeout(poll, Math.max(1, due + 40 - now));
    } else if (group.finished || now > due + 1000 || now >= end) {
      cancel();
    } else {
      timer = setTimeout(poll, Math.min(160, Math.max(20, now - due)));
    }
  }
  return cancel;
}
