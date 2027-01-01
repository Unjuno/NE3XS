// Independent of commit metadata in the two repositories.
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
const paths=execFileSync("git",["ls-files","-z","--","worker","nexus","drizzle","package.json","package-lock.json","vite.config.ts","next.config.ts","scripts","vendor","public"],{encoding:"utf8"}).split("\0").filter(Boolean).sort();
const hash=createHash("sha256");
for(const path of paths){
  const bytes=readFileSync(path);
  hash.update(path+"\0"+bytes.length+"\0").update(bytes);
}
const sha256=hash.digest("hex");
if(process.argv.includes("--write"))writeFileSync("release.json",JSON.stringify({sha256})+"\n");
if(JSON.parse(readFileSync("release.json")).sha256!==sha256)throw Error("Stale release.json");
console.log(sha256);
