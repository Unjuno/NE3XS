// Per binding scope. No SQL, parameters, account data or identifiers in logs.
// D1 first() omits metadata. Use one all() on the same query and project its first row.
export function sampleSync(db, transport, observe = null, before = null) {
  const start = Date.now();
  const counts = {transport, calls:0, statements:0, measured:0, rowsRead:0, rowsWritten:0};
  const originals = new WeakMap();
  function record(result) {
    const m = result?.meta;
    if (Number.isFinite(m?.rows_read) && Number.isFinite(m.rows_written)) {
      counts.measured++;
      counts.rowsRead += m.rows_read;
      counts.rowsWritten += m.rows_written;
    }
  }
  function wrap(stmt) {
    const handle = {bind: (...args) => wrap(stmt.bind(...args))};
    for (const key of ["all","run","first"]) handle[key] = async (...args) => {
      counts.calls++;
      counts.statements++;
      const began = Date.now();
      if (before) await before();
      const result = key === "first" ? await stmt.all() : await stmt[key](...args);
      record(result);
      observe?.([result.meta], began);
      if (key === "first") {
        const row = result.results[0] ?? null;
        if (row === null || args[0] === undefined) return row;
        if (!Object.hasOwn(row,args[0])) throw Error("D1 column missing");
        return row[args[0]];
      }
      return result;
    };
    originals.set(handle,stmt);
    return handle;
  }
  return {
    DB: {
      prepare: query => wrap(db.prepare(query)),
      async batch(statements) {
        counts.calls++;
        counts.statements += statements.length;
        const began = Date.now();
        if (before) await before();
        const values = await db.batch(statements.map(s => originals.get(s) ?? s));
        values.forEach(record);
        observe?.(values.map(v=>v.meta), began);
        return values;
      }
    },
    report: () => ({ ...counts, complete: counts.measured === counts.statements, elapsedMs: Date.now()-start })
  };
}
