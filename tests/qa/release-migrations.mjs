// node --test tests/qa/release-migrations.mjs
// Exercise the numbered SQL files directly, independently of the deployment runner.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const files = readdirSync("drizzle")
  .filter((name) => /^\d{4}_.*\.sql$/.test(name))
  .sort();

function populate(db) {
  db.exec(`
    INSERT INTO users(id,created,age,mode,seen) VALUES
      ('owner',unixepoch()-900000,1,'ask',unixepoch()),
      ('recipient',unixepoch()-900000,1,'answer',unixepoch()),
      ('stale',unixepoch()-900000,1,'answer',unixepoch()-90);
    INSERT INTO sessions VALUES('test-only','owner',unixepoch()+600);
    INSERT INTO prompts VALUES('question','owner','fixture','[]','ja','','adaptive',3,0,unixepoch(),unixepoch()+600,0);
    INSERT INTO assignments VALUES('question','recipient','A001',unixepoch(),0);
    INSERT INTO responses VALUES('answer','question','recipient','text',unixepoch(),null,0);
    INSERT INTO post_media VALUES('fixture','owner','question','question','ia',null,unixepoch()+600);
    INSERT INTO movements VALUES
      ('m0','mint','owner',10000000,'grant',null,null,unixepoch(),null),
      ('m1','owner','sink',3000000,'question','question',null,unixepoch(),'owner'),
      ('m2','owner','esc:question',1000000,'reserve','question',null,unixepoch(),'owner'),
      ('m3','mint','recipient',1000000,'view_reward','question','answer',unixepoch(),'owner');
    INSERT INTO user_events(u,p,at) VALUES('owner','question',unixepoch());
    INSERT INTO idempotency_keys VALUES('owner','key','hash','{"id":"question"}',unixepoch());
    INSERT INTO limits VALUES
      ('owner:r1',90,unixepoch()+120),('owner:w1',60,unixepoch()+120),
      ('stale:r0',3,unixepoch()-1),('award:question',3,unixepoch()+600);
  `);
}

// Exclude only the new feature marker. DDL can change the query scan order.
function contents(db) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'",
    )
    .all();
  return Object.fromEntries(
    tables.map(({ name }) => {
      const filter = name === "config" ? " WHERE k IS NOT 'quiet_epoch'" : "";
      const rows = db
        .prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"${filter}`)
        .all();
      return [name, rows.map((row) => JSON.stringify(row)).sort()];
    }),
  );
}

test("preserve populated data and restore exact schema through 0045 → 0048 → 0045 → 0048", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  assert.deepEqual(files.slice(45, 49), [
    "0045_signal_rank.sql",
    "0046_quiet_wakeup.sql",
    "0047_answer_presence.sql",
    "0048_quota_expiry.sql",
  ]);
  for (const [i, file] of files.slice(0, 46).entries()) {
    assert.equal(Number(file.slice(0, 4)), i, file);
    db.exec(readFileSync("drizzle/" + file, "utf8"));
  }
  populate(db);
  const baseline = contents(db);
  const schemas = new Map();
  const marker = () =>
    db.prepare("SELECT v FROM config WHERE k='quiet_epoch'").get()?.v;
  const objects = () =>
    db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
      )
      .all();
  const triggers = ["users", "sessions", "events"]
    .flatMap((table) =>
      ["insert", "delete", "update"].map((op) => `quiet_${table}_${op}`),
    )
    .sort();
  let boundaries = 0;
  function check(version) {
    const schema = objects();
    if (schemas.has(version)) assert.deepEqual(schema, schemas.get(version));
    schemas.set(version, schema);
    const names = schema.map((obj) => obj.name);
    assert.equal(names.includes("active_users"), version < 47);
    assert.equal(names.includes("answer_presence"), version >= 47);
    assert.equal(names.includes("limit_expiry"), version < 48);
    assert.deepEqual(
      names.filter((name) => name.startsWith("quiet_")),
      version >= 46 ? triggers : [],
    );
    if (version >= 46) assert.match(marker(), /^q:[0-9A-F]{32}$/);
    else assert.equal(marker(), undefined);
    assert.deepEqual(contents(db), baseline);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      db.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
    assert.deepEqual(
      db.prepare("SELECT * FROM emp_balance ORDER BY account").all(),
      db
        .prepare(
          "SELECT account,sum(delta_micro_emp) AS micro FROM ledger_entries GROUP BY account ORDER BY account",
        )
        .all(),
    );
    assert.deepEqual(
      { ...db.prepare("SELECT * FROM wallets WHERE user_id='owner'").get() },
      {
        user_id: "owner",
        available_micro_emp: 6000000,
        reserved_micro_emp: 1000000,
      },
    );
  }

  let version = 45;
  check(version);
  for (const next of [46, 47, 48, 47, 46, 45, 46, 47, 48]) {
    const path =
      (next > version ? "drizzle/" : "scripts/rollback/") +
      files[Math.max(version, next)];
    for (const sql of readFileSync(path, "utf8").split(
      "--> statement-breakpoint",
    )) {
      if (!sql.trim()) continue;
      db.exec(sql);
      boundaries++;
      // Even if interrupted, a published marker requires every invalidator.
      const names = objects().map((obj) => obj.name);
      if (marker() !== undefined)
        assert.deepEqual(
          names.filter((name) => name.startsWith("quiet_")),
          triggers,
          path,
        );
      assert.ok(
        names.includes("active_users") || names.includes("answer_presence"),
        path,
      );
    }
    version = next;
    check(version);
  }
  t.diagnostic(
    JSON.stringify({
      boundaries,
      tables: Object.keys(baseline).length,
      rows: Object.values(baseline).reduce((sum, rows) => sum + rows.length, 0),
      movements: baseline.movements.length,
      limits: baseline.limits.length,
      receipts: baseline.idempotency_keys.length,
    }),
  );
});

test(
  "built migration files exactly match source",
  {
    skip:
      !existsSync("dist") && "build dist before checking packaged migrations",
  },
  (t) => {
    const artifacts = (dir) =>
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) =>
          (entry.parentPath + "/" + entry.name).slice(dir.length + 1),
        )
        .sort();
    // Handwritten SQL can skip snapshots, but snapshots must form one chain.
    let parent = "00000000-0000-0000-0000-000000000000";
    const ids = new Set([parent]);
    const snapshots = readdirSync("drizzle/meta").filter(f => /^\d{4}_snapshot\.json$/.test(f)).sort();
    assert.ok(snapshots.length);
    for (const file of snapshots) {
      const { id, prevId } = JSON.parse(readFileSync("drizzle/meta/" + file, "utf8"));
      assert.equal(prevId, parent, file);
      assert.ok(id && !ids.has(id), file);
      ids.add(id);
      parent = id;
    }
    const build = "dist/.openai/drizzle";
    const source = artifacts("drizzle");
    assert.deepEqual(artifacts(build), source);
    for (const file of source)
      assert.deepEqual(
        readFileSync(build + "/" + file),
        readFileSync("drizzle/" + file),
        file,
      );
    t.diagnostic(
      JSON.stringify({ sql: files.length, artifacts: source.length }),
    );
  },
);
