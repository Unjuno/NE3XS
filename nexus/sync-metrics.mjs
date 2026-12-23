// One sync only. No SQL, parameters, account data or identifiers in logs.
// D1 first() has no metadata: report coverage, never infer zero row reads.
export function sampleSync(db, transport) {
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
      const result = await stmt[key](...args);
      if (key !== "first") record(result);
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
        const values = await db.batch(statements.map(s => originals.get(s) ?? s));
        values.forEach(record);
        return values;
      }
    },
    report: () => ({ ...counts, elapsedMs: Date.now()-start })
  };
}
