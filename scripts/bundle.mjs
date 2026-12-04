// Bundles the extension and its runtime libraries into one file, so the VSIX
// needs no node_modules and nothing is ever resolved or fetched at run time.
import { build } from "esbuild";

await build({
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  sourcemap: true,
  legalComments: "eof",
  logLevel: "warning",
});
