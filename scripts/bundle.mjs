// Bundles the extension and its runtime libraries into one file, so the VSIX
// needs no node_modules and nothing is ever resolved or fetched at run time.
import { build } from "esbuild";

/**
 * The TypeScript library can load these for profiling and debugging itself. CIMP
 * does neither. Leaving them out means the bundle cannot open an inspector port
 * or load a package that happens to be installed nearby.
 */
const leaveOut = {
  name: "leave-out",
  setup({ onLoad, onResolve }) {
    onResolve({ filter: /^(?:inspector|source-map-support)$/ }, ({ path }) => ({ path, namespace: "left-out" }));
    onLoad({ filter: /.*/, namespace: "left-out" }, () => ({ contents: "module.exports = {};" }));
  },
};

await build({
  // The check runs outside VS Code, so it is a program of its own.
  entryPoints: ["src/extension.ts", "src/check.ts"],
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  plugins: [leaveOut],
  // Names stay readable in logs and stack traces.
  minifySyntax: true,
  minifyWhitespace: true,
  sourcemap: true,
  legalComments: "eof",
  logLevel: "warning",
});
