// Bundles the MCP entry points into dist/ so a plugin install needs no
// node_modules and no tsx at runtime.
//
// The output directory is dist/mcp/ deliberately. Several modules locate their
// assets relative to their own directory, and dist/mcp/ sits exactly as deep as
// src/workflows/, so resolve(moduleDir, "..", "..", ...) keeps pointing at the
// package root for standard_jobs/, standard_schemas/ and package.json.
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "dist", "mcp");

const entryPoints = {
  server: join(root, "src", "mcp", "server.ts"),
  "deepschema-hook": join(root, "src", "mcp", "deepschema-hook.ts"),
};

// Read at runtime from a path relative to the bundle, so they must sit beside it.
const assets = [
  ["src/workflows/job.schema.json", "job.schema.json"],
  ["src/deepschema/deepschema_schema.json", "deepschema_schema.json"],
  ["src/reviews/deepreview_schema.json", "deepreview_schema.json"],
];

await rm(join(root, "dist"), { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  entryPoints,
  outdir: outDir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: false,
  banner: {
    // createRequire keeps CommonJS dependencies working inside an ESM bundle.
    js: [
      "#!/usr/bin/env node",
      'import { createRequire as __deepworkCreateRequire } from "node:module";',
      "const require = __deepworkCreateRequire(import.meta.url);",
    ].join("\n"),
  },
});

for (const [from, to] of assets) {
  await cp(join(root, from), join(outDir, to));
}

console.log(`built ${Object.keys(entryPoints).join(", ")} into dist/mcp`);
