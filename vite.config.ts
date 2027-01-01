import vinext from "vinext";
import { defineConfig, type Plugin } from "vite";
import { brotliCompressSync } from "node:zlib";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { transform } from "esbuild";
import hostingConfig from "./.openai/hosting.json";
import { readExecutionProfile } from "./scripts/execution-profile.mjs";
import { configureToolEnvironment } from "./scripts/tool-environment.mjs";
import { sites } from "./scripts/vite/sites-vite-plugin";
import { connectorPreview } from "./scripts/vite/connector-preview-plugin.mjs";

// These are standalone browser resources served from the Worker. The URL
// must hash the exact response, including any minification and UTF-8 text.
function browserAssets(minify: boolean): Plugin {
  const compile = async (file: string, css: boolean) =>
    (await transform(await readFile(file, "utf8"), {
      loader: css ? "css" : "js",
      format: css ? undefined : "esm",
      charset: "utf8",
      minify,
      sourcefile: file,
    })).code;
  const hash = (text: string) => createHash("sha256").update(text);
  return {
    name: "ne3xs-client",
    enforce: "pre",
    async load(id) {
      if (!id.endsWith("?raw&ne3xs")) return;
      const file = id.slice(0, -"?raw&ne3xs".length);
      this.addWatchFile(file);
      const css = file.endsWith(".css");
      const image = join(dirname(file), "crystal.webp");
      this.addWatchFile(image);
      const webp = await readFile(image);
      const art = "/crystal-" + hash(webp.toString("base64")).digest("hex").slice(0,20) + ".webp";
      const compiled = await compile(file, css);
      const code = css ? compiled.replaceAll("/crystal.png", art) : compiled;
      const br = minify ? brotliCompressSync(code).toString("base64") : "";
      const version = hash(code).digest("hex");
      const source = `export default ${JSON.stringify(code)}; export const version = "${version}"; export const compressed = "${br}"; export const art = "${art}";`;
      if (css) return source;

      // Signed-in users can load the script, style and crystal in one cached
      // module. Only build inputs can contribute to the style hashes.
      const style = join(dirname(file), "style.css");
      this.addWatchFile(style);
      const sheet = (await compile(style, true)).replaceAll("/crystal.png", art);
      const packed = sheet.replaceAll(art, "data:image/webp;base64," + webp.toString("base64"));
      if (packed === sheet) throw Error("Missing crystal in signed-in stylesheet");
      const prefix = `{const s=document.createElement("style");s.textContent=${JSON.stringify(packed)};document.head.append(s);document.documentElement.hidden=false;}\n`;
      // The cold HTML uses the same bytes as the external module. Fail
      // closed if a future source could change the HTML parser state or
      // be normalized on the way to Cache Storage.
      if (/<\/?script|<!--|[\r\0]/i.test(prefix + code))
        throw Error("Unsafe inline client module");
      const app = {
        prefix,
        version: hash(prefix + code).digest("hex"),
        style: hash(packed).digest("base64"),
        fallback: hash(sheet).digest("base64"),
      };
      return source + `export const app = ${JSON.stringify(app)};`;
    },
  };
}

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const managedLinux = readExecutionProfile() === "managed-linux";

const localBindingConfig = {
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: "site-creator-d1",
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async ({ command }) => {
  configureToolEnvironment(process.cwd());

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      ...(managedLinux
        ? { host: "0.0.0.0", allowedHosts: ["terminal.local"] }
        : {}),
      ...(isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
    },
    plugins: [
      browserAssets(command === "build"),
      vinext(),
      sites({ mockAuth: !managedLinux }),
      connectorPreview(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        config: {
          ...localBindingConfig,
          ...(command === "serve"
            ? {
                services: [
                  {
                    binding: "CONNECTORS",
                    service: "sites-connector-preview",
                    entrypoint: "ConnectorPreview",
                  },
                ],
              }
            : {}),
        },
        ...(command === "serve"
          ? {
              auxiliaryWorkers: [
                {
                  config: {
                    name: "sites-connector-preview",
                    main: "./scripts/connector-preview/worker.mjs",
                    compatibility_date: "2026-05-15",
                  },
                },
              ],
            }
          : {}),
      }),
    ],
  };
});
