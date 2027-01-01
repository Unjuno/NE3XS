// Offline release identity. Include every generated file, excluding mtimes.
import {createHash} from "node:crypto";
import {readFileSync,readdirSync} from "node:fs";
import {execFileSync} from "node:child_process";
const sha = bytes=>createHash("sha256").update(bytes).digest("hex");
function list(dir){
  return readdirSync(dir,{withFileTypes:true}).flatMap(e=>{
    const path=dir+"/"+e.name;
    if(e.isDirectory())return list(path);
    if(!e.isFile())throw Error("Unexpected entry "+path);
    return [path];
  });
}
const version=readFileSync("nexus/ui.js","utf8").match(/class="releaseId">NE3XS (v\d+)</)?.[1];
if(!version)throw Error("Missing release label");
// Only normalize the per-build random secret in the comparison. Never
// rewrite the real manifests, hard-code a secret or print the secret.
const ephemeral=[];
// vinext 1.4 separates per-build values from deterministic worker chunks.
// Parse data only. Keep the stable build and RSC compatibility IDs in the hash.
const rscPath="dist/server/RSC_BUILD_ID";
const valuesPath="dist/server/ssr/__vinext_build_values.js";
const rsc=readFileSync(rscPath,"utf8");
const source=readFileSync(valuesPath,"utf8");
const literal=source.match(/^export const __vinext_build_values = (\{[^\n]+\});\s*$/)?.[1];
if(!literal)throw Error("Unexpected vinext build module");
const values=JSON.parse(literal);
if(JSON.stringify(values)!==literal || values.__VINEXT_RSC_BUILD_IDENTITY!==rsc ||
   values.__VINEXT_PRERENDER_SECRET!==JSON.parse(readFileSync("dist/server/vinext-server.json","utf8")).prerenderSecret)
  throw Error("Inconsistent vinext build values");
for(const [name,length] of Object.entries({
  RSC_BUILD_IDENTITY:32, REVALIDATE_SECRET:64, DRAFT_MODE_SECRET:32,
  PRERENDER_SECRET:64, PREVIEW_MODE_ID:32, PREVIEW_MODE_SIGNING_KEY:64,
  PREVIEW_MODE_ENCRYPTION_KEY:64,
})){
  const key="__VINEXT_"+name;
  if(typeof values[key]!=="string" || values[key].length!==length || !/^[0-9a-f]+$/.test(values[key]))
    throw Error("Invalid vinext field "+key);
  values[key]="<per-build>";
  ephemeral.push(valuesPath+"."+key);
}
ephemeral.push(rscPath);
function digest(path){
  if(path===rscPath)return sha("<per-build>");
  if(path===valuesPath)return sha(source.replace(literal,JSON.stringify(values)));
  const bytes=readFileSync(path);
  if(!/^dist\/server\/(ssr\/)?vinext-server\.json$/.test(path))return sha(bytes);
  const manifest=JSON.parse(bytes);
  if(!/^[0-9a-f]{64}$/.test(manifest.prerenderSecret))throw Error("Invalid prerender secret");
  ephemeral.push(path+".prerenderSecret");
  manifest.prerenderSecret="<per-build>";
  return sha(JSON.stringify(manifest));
}
const files=Object.fromEntries(list("dist").sort().map(p=>[p,digest(p)]));
if(!files["dist/server/index.js"])throw Error("No worker");
console.log(JSON.stringify({version,source:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),
  node:process.version,ephemeral,lock:sha(readFileSync("package-lock.json")),files},null,2));
