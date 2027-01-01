import type { NextConfig } from "next";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

// Stable across checkouts and independent of the private Sites project ID.
// Never reuse an asset namespace after changing a build input.
function buildIdentity() {
    const hash = createHash("sha256");
    function add(path: string) {
      const content = readFileSync(path);
      hash.update(path + "\0" + content.length + "\0").update(content);
    }
    for (const dir of ["app","components","hooks","lib","nexus","public","worker","scripts","vendor"]) {
      for (const entry of readdirSync(dir, {recursive:true, withFileTypes:true})
        .filter(e=>e.isFile()).map(e=>e.parentPath+"/"+e.name).sort()) add(entry);
    }
    for(const f of ["package.json","package-lock.json","next.config.ts","vite.config.ts","tsconfig.json","postcss.config.mjs"])add(f);
    return hash.digest("hex").slice(0,32);
}
const identity = buildIdentity();
const nextConfig: NextConfig = {
  generateBuildId: () => identity,
  deploymentId: identity,
};
export default nextConfig;
