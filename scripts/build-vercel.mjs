// Bundles Kampus into Vercel's prebuilt output: one Node function that serves every path.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const out = new URL("../.vercel/output/", import.meta.url), fn = new URL("functions/kampus.func/", out);
rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });
await build({ entryPoints: ["src/node.ts"], outfile: fileURLToPath(new URL("index.mjs", fn)), bundle: true, platform: "node", target: "node22", format: "esm", loader: { ".md": "text" }, minifySyntax: true, legalComments: "none",
  banner: { js: 'import { createRequire as nodeRequire } from "node:module"; const require = nodeRequire(import.meta.url);' } });
writeFileSync(new URL(".vc-config.json", fn), JSON.stringify({ runtime: "nodejs22.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 60, memory: 1024, regions: ["fra1"] }));
writeFileSync(new URL("config.json", out), JSON.stringify({ version: 3, routes: [{ src: "/.*", dest: "/kampus" }] }));
