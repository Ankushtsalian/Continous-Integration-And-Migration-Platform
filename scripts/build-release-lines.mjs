// Maintainer tool: regenerates the bundled Node.js release catalog from two
// files that the maintainer has already downloaded. It performs no network I/O.
//
//   schedule.json  https://github.com/nodejs/Release/blob/main/schedule.json
//   index.json     https://nodejs.org/dist/index.json
//
// Usage: node scripts/build-release-lines.mjs <schedule.json> <index.json> <retrieved YYYY-MM-DD>
import { readFileSync, writeFileSync } from "node:fs";

const [schedulePath, indexPath, retrievedOn] = process.argv.slice(2);
if (!schedulePath || !indexPath || !/^\d{4}-\d{2}-\d{2}$/.test(retrievedOn ?? "")) {
  console.error("Usage: build-release-lines.mjs <schedule.json> <index.json> <YYYY-MM-DD>");
  process.exit(1);
}

const schedule = JSON.parse(readFileSync(schedulePath, "utf8"));
const index = JSON.parse(readFileSync(indexPath, "utf8"));
const lineOf = (major, minor) => (major === 0 ? `0.${minor}` : String(major));

const lines = new Map();
const ensure = (id) => {
  if (!lines.has(id)) lines.set(id, { id, releases: [] });
  return lines.get(id);
};

for (const [key, entry] of Object.entries(schedule)) {
  const line = ensure(key.slice(1));
  line.start = entry.start;
  if (entry.lts) line.lts = entry.lts;
  if (entry.maintenance) line.maintenance = entry.maintenance;
  line.end = entry.end;
  if (entry.codename) line.codename = entry.codename;
}
for (const { version, v8, openssl, modules, npm } of index) { // newest first
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(version); // stable releases only
  if (!match) continue;
  const line = ensure(lineOf(Number(match[1]), Number(match[2])));
  line.releases.push(match.slice(1).map(Number));
  if (v8 && openssl && modules && npm) {
    const short = (text) => text.split(".").slice(0, 2).join(".");
    const next = { since: match.slice(1).join("."), abi: modules, v8: short(v8), openssl: short(openssl), npm: npm.split(".")[0] };
    const [later] = (line.components ??= []);
    // Keep only the releases in which something changed, oldest first.
    if (later && ["abi", "v8", "openssl", "npm"].every((key) => later[key] === next[key])) line.components.shift();
    line.components.unshift(next);
  }
}

const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const sorted = [...lines.values()]
  .map((line) => ({ ...line, releases: line.releases.sort(compare).map((r) => r.join(".")) }))
  .sort((a, b) => compare(a.id.split(".").map(Number).concat(0, 0), b.id.split(".").map(Number).concat(0, 0)));

const document = {
  schemaVersion: 1,
  technology: "nodejs",
  retrievedOn,
  sources: [
    "https://github.com/nodejs/Release/blob/main/schedule.json",
    "https://nodejs.org/dist/index.json",
  ],
  lines: sorted,
};
// One release line per text line keeps catalog updates reviewable.
const body = JSON.stringify({ ...document, lines: "@@" }, null, 2).replace(
  '"@@"',
  `[\n${sorted.map((line) => `    ${JSON.stringify(line)}`).join(",\n")}\n  ]`,
);
writeFileSync(new URL("../migration-rules/node/releases/release-lines.json", import.meta.url), `${body}\n`);
console.log(`Wrote ${sorted.length} release lines.`);
