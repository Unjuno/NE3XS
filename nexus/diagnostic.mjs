// Per binding scope. No SQL, parameters, account data or identifiers in logs.
// D1 first() omits metadata. Use one all() on the same query and project its first row.
// Keep one small wrapper per active statement. Long-lived sockets do not
// need their own WeakMap of already executed statements.
class Statement {
  constructor(owner, statement) {
    this.owner = owner;
    this.statement = statement;
  }
  bind(...args) {
    return new Statement(this.owner, this.statement.bind(...args));
  }
  all(...args) {
    return this.owner.call(this.statement, "all", args);
  }
  run(...args) {
    return this.owner.call(this.statement, "run", args);
  }
  first(...args) {
    return this.owner.call(this.statement, "first", args);
  }
}
export function measureBinding(db, transport, observe) {
  const start = Date.now();
  const counts = {
    transport,
    calls: 0,
    statements: 0,
    measured: 0,
    rowsRead: 0,
    rowsWritten: 0,
  };
  const timings = [];

  function record(result) {
    const m = result?.meta;
    observe?.(m);
    if (Number.isFinite(m?.rows_read) && Number.isFinite(m.rows_written)) {
      counts.measured++;
      counts.rowsRead += m.rows_read;
      counts.rowsWritten += m.rows_written;
    }
  }
  const owner = {
    async call(stmt, key, args) {
      counts.calls++;
      counts.statements++;
      const began = Date.now();

      let result;
      try {
        result = await (key === "first" ? stmt.all() : stmt[key](...args));
      } catch (error) {
        observe?.(null);
        throw error;
      }
      record(result);
      if (!observe) timings.push(Date.now() - began);
      if (key === "first") {
        const row = result.results[0] ?? null;
        if (row === null || args[0] === undefined) return row;
        if (!Object.hasOwn(row, args[0])) throw Error("D1 column missing");
        return row[args[0]];
      }
      return result;
    },
  };
  return {
    DB: {
      routingScope: db.routingScope ?? db,
      prepare: (query) => new Statement(owner, db.prepare(query)),
      async batch(statements) {
        counts.calls++;
        counts.statements += statements.length;
        const began = Date.now();

        let values;
        try {
          values = await db.batch(
            statements.map((s) =>
              s instanceof Statement && s.owner === owner ? s.statement : s,
            ),
          );
        } catch (error) {
          for (const s of statements) observe?.(null);
          throw error;
        }
        values.forEach(record);
        if (!observe) timings.push(Date.now() - began);
        return values;
      },
    },
    report: () => ({
      ...counts,
      timings,
      complete: counts.measured === counts.statements,
      elapsedMs: Date.now() - start,
    }),
  };
}

// Cache only adapters for the exact same binding, transport and observer.
// Statements, parameters and results never enter these caches.
const observers = new WeakMap();
export function observedBinding(db, channel, observe) {
  let bindings = observers.get(observe);
  if (!bindings) observers.set(observe, (bindings = new WeakMap()));
  let channels = bindings.get(db);
  if (!channels) bindings.set(db, (channels = new Map()));
  if (!channels.has(channel))
    channels.set(
      channel,
      measureBinding(db, channel, (m) =>
        observe(channel, m?.rows_read, m?.rows_written),
      ).DB,
    );
  return channels.get(channel);
}

// Worker-local counters. No SQL, parameters or session identifiers.
// Emit on the first operation, then every 64 statements or 30s of activity.
export function continuous(
  report = (row) => console.info("NE3XS D1", JSON.stringify(row)),
) {
  const totals = new Map(),
    bindings = new WeakMap();
  return (db, channel) => {
    let cache = bindings.get(db);
    if (!cache && db) bindings.set(db, (cache = new Map()));
    if (cache?.has(channel)) return cache.get(channel);
    if (!totals.has(channel))
      totals.set(channel, {
        channel,
        statements: 0,
        measured: 0,
        rowsRead: 0,
        rowsWritten: 0,
        last: 0,
      });
    const t = totals.get(channel);
    const adapter = measureBinding(db, channel, (m) => {
      t.statements++;
      if (Number.isFinite(m?.rows_read) && Number.isFinite(m?.rows_written)) {
        t.measured++;
        t.rowsRead += m.rows_read;
        t.rowsWritten += m.rows_written;
      }
      if (
        t.statements === 1 ||
        t.statements % 64 === 0 ||
        Date.now() - t.last >= 30000
      ) {
        t.last = Date.now();
        report({ ...t, complete: t.statements === t.measured });
      }
    }).DB;
    cache?.set(channel, adapter);
    return adapter;
  };
}
