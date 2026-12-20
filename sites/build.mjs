import { build } from "esbuild";
import { readFile, cp } from "node:fs/promises";
import path from "node:path";
await build({
  entryPoints: ["worker/index.ts"],
  outfile: "dist/worker.mjs",
  format: "esm",
  platform: "browser",
  target: "es2022",
  bundle: true,
  plugins: [
    {
      name: "inline-source",
      setup(b) {
        b.onResolve({ filter: /\?raw$/ }, (args) => ({
          path: path.resolve(args.resolveDir, args.path.slice(0, -4)),
          namespace: "raw",
        }));
        b.onLoad({ filter: /.*/, namespace: "raw" }, async (args) => ({
          contents: await readFile(args.path, "utf8"),
          loader: "text",
        }));
      },
    },
  ],
});
await cp("drizzle", "dist/drizzle", { recursive: true });
