// Parse non-UI sources and all test scripts without running historical clients.
// Apply every tracked D1 migration in order to a fresh, in-memory SQLite DB.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  {encoding:"utf8"}).split("\0").filter(Boolean).sort();
const counts = {};
for (const file of files) {
  if (/^(components\/|hooks\/|nexus\/ui\.js$)/.test(file)) continue;
  const ext = file.split(".").at(-1);
  if (["mjs","js","ts","mts"].includes(ext)) {
    const parsed = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    assert.equal(parsed.parseDiagnostics.length, 0, file+" "+parsed.parseDiagnostics.map(d=>d.messageText).join(", "));
  } else if (ext === "py") {
    execFileSync("python3", ["-c", "import pathlib, sys; p=pathlib.Path(sys.argv[1]); compile(p.read_bytes(), str(p), 'exec')", file]);
  } else if (ext === "sh") {
    execFileSync("bash", ["-n", file]);
  } else continue;
  counts[ext] = (counts[ext] ?? 0)+1;
}
const db = new DatabaseSync(":memory:");
const migrations = files.filter(f => /^drizzle\/\d{4}_.*\.sql$/.test(f));
assert.ok(migrations.length >= 46);
for (const [i,path] of migrations.entries()) {
  assert.equal(Number(path.slice(8,12)),i,path);
  db.exec(readFileSync(path,"utf8"));
}
assert.deepEqual(db.prepare("pragma foreign_key_check").all(),[]);
assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
const objects = db.prepare("select type,count(*) n from sqlite_master where name not like 'sqlite_%' group by type").all();
db.close();
console.log(JSON.stringify({parsed:counts,migrations:migrations.length,objects}));
