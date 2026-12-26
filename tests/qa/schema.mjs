// Both supported runners can start at the same checkpoint. Resolve migrations
// relative to the checkout under test, including when comparing older builds.
import { readFileSync, readdirSync } from "node:fs";

export const checkpoint = 38;

function* migrations(){
  for(const file of readdirSync("drizzle").sort()){
    if(!/^\d{4}_.*\.sql$/.test(file) || Number(file.slice(0,4))<=checkpoint)continue;
    yield readFileSync("drizzle/"+file,"utf8");
  }
}

export function migrateSQLite(db){
  for(const sql of migrations())db.raw.exec(sql);
  return db;
}

export async function migrateD1(db){
  for(const sql of migrations())
    for(const part of sql.split("--> statement-breakpoint"))
      if(part.trim())await db.prepare(part.trim()).run();
}
