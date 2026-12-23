// Per binding scope. No SQL, parameters, account data or identifiers in logs.
// D1 first() omits metadata. Use one all() on the same query and project its first row.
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
  const originals = new WeakMap();
  function record(result) {
    const m = result?.meta;
    observe?.(m);
    if (Number.isFinite(m?.rows_read) && Number.isFinite(m.rows_written)) {
      counts.measured++;
      counts.rowsRead += m.rows_read;
      counts.rowsWritten += m.rows_written;
    }
  }
  function wrap(stmt) {
    const handle = { bind: (...args) => wrap(stmt.bind(...args)) };
    for (const key of ["all", "run", "first"])
      handle[key] = async (...args) => {
        counts.calls++;
        counts.statements++;
        const began = Date.now();

        let result;
        try { result=await (key==="first"?stmt.all():stmt[key](...args)); }
        catch(error){observe?.(null);throw error;}
        record(result);
        if(!observe)timings.push(Date.now() - began);
        if (key === "first") {
          const row = result.results[0] ?? null;
          if (row === null || args[0] === undefined) return row;
          if (!Object.hasOwn(row, args[0])) throw Error("D1 column missing");
          return row[args[0]];
        }
        return result;
      };
    originals.set(handle, stmt);
    return handle;
  }
  return {
    DB: {
      routingScope: db.routingScope ?? db,
      prepare: (query) => wrap(db.prepare(query)),
      async batch(statements) {
        counts.calls++;
        counts.statements += statements.length;
        const began = Date.now();

        let values;
        try { values=await db.batch(statements.map(s=>originals.get(s)??s)); }
        catch(error){for(const s of statements)observe?.(null);throw error;}
        values.forEach(record);
        if(!observe)timings.push(Date.now() - began);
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

// A time-limited, test-browser-only switch. Does not authorize any API.
export async function diagnostics(req, db, start) {
  if (start > 1797900471815) return null;
  const label = req.headers
    .get("cookie")
    ?.match(/(?:^|; *)__Host-ne3xs_diag=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!label) return null;
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(label),
  );
  const hex = Array.from(new Uint8Array(hash), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  if (
    hex !== "disabled-in-public-snapshot"
  )
    return null;
  const scope = measureBinding(db, "http");
  return {
    DB: scope.DB,
    frame: () => measureBinding(db, "ws"),
    report: () => ({ ...scope.report(), workerMs: Date.now() - start }),
  };
}

// Worker-local counters. No SQL, parameters or session identifiers.
// Emit on the first operation, then every 64 statements or 30s of activity.
export function continuous(report = row => console.info("NE3XS D1",JSON.stringify(row))) {
  const totals=new Map();
  return (db,channel)=>{
    if(!totals.has(channel))totals.set(channel,{channel,statements:0,measured:0,rowsRead:0,rowsWritten:0,last:0});
    const t=totals.get(channel);
    return measureBinding(db,channel,m=>{
      t.statements++;
      if(Number.isFinite(m?.rows_read)&&Number.isFinite(m?.rows_written)){
        t.measured++;t.rowsRead+=m.rows_read;t.rowsWritten+=m.rows_written;
      }
      if(t.statements===1||t.statements%64===0||Date.now()-t.last>=30000){
        t.last=Date.now();
        report({...t,complete:t.statements===t.measured});
      }
    }).DB;
  };
}
