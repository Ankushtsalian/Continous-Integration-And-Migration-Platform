// Stands in for node_modules/eslint/bin/eslint.js in tests. Reports `== null` as eqeqeq, which
// it cannot fix, and `let` as prefer-const, which `--fix` turns into `const`.
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.name === "node_modules"
      ? []
      : entry.isDirectory()
        ? walk(path.join(dir, entry.name))
        : entry.name.endsWith(".js")
          ? [path.join(dir, entry.name)]
          : [],
  );
const fix = args.includes("--fix");
const values = new Set(["json", "problem,suggestion,layout"]);
const files = args.includes(".") ? walk(".") : args.filter((arg) => !arg.startsWith("--") && !values.has(arg));
if (fix) {
  for (const file of files) {
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\blet /g, "const "));
  }
}
const report = files.map((file) => ({
  filePath: path.resolve(file),
  messages: fs
    .readFileSync(file, "utf8")
    .split("\n")
    .flatMap((text, index) => [
      ...(/[^=!]== null/.test(text) ? [{ ruleId: "eqeqeq", line: index + 1, severity: 2 }] : []),
      ...(/\blet /.test(text) ? [{ ruleId: "prefer-const", line: index + 1, severity: 2 }] : []),
    ]),
}));
console.log(JSON.stringify(report));
process.exitCode = report.some(({ messages }) => messages.length > 0) ? 1 : 0;
