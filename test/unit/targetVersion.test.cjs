const assert = require("node:assert/strict");
const { before, test } = require("node:test");
const { LocalReleaseCatalog } = require("../../out/core/version-management/LocalReleaseCatalog.js");
const { TargetAssessor } = require("../../out/core/version-management/TargetAssessor.js");
const { parseNodeVersion } = require("../../out/core/version-management/nodeVersionParser.js");
const { catalogPath, NOW, runtimes } = require("../helpers.cjs");

let catalog;
let assessor;
before(async () => {
  catalog = await LocalReleaseCatalog.load(catalogPath);
  assessor = new TargetAssessor(catalog, () => NOW);
});

const assess = (target, source, local = runtimes()) =>
  assessor.assess(parseNodeVersion(target), source && parseNodeVersion(source), local);

test("accepts major, minor, patch, wildcard, prefixed and codename input", () => {
  const cases = { 22: "22", "22.15": "22.15", "v22.15.0": "22.15.0", "22.x": "22", " 18 ": "18", Jod: "22", "lts/iron": "20", 0.12: "0.12" };
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(assessor.parseInput(input).version?.text, expected, input);
  }
});

test("rejects input that cannot be a Node.js release", () => {
  for (const input of ["", "abc", ">=18", "lts/*", "18.x.1", "-1", "1.2.3.4", "0"]) {
    assert.equal(assessor.parseInput(input).ok, false, input);
  }
  for (const input of ["2", "14.99.0", "22.15.9", "0.13"]) {
    assert.match(assessor.parseInput(input).reason, /never published/, input);
  }
});

test("accepts versions newer than the catalog but marks them unverified", () => {
  for (const input of ["27", "40.1.2", "26.99.0"]) {
    const { ok, version } = assessor.parseInput(input);
    assert.equal(ok, true, input);
    const result = assess(version.text, "18");
    assert.equal(result.existence, "unverified", input);
    assert.match(result.notices.join(), /cannot confirm/, input);
  }
});

test("any pair of catalog release lines can be assessed; none is hardcoded", () => {
  const ids = catalog.lines.map((line) => line.id);
  ids.forEach((source, from) => {
    ids.forEach((target, to) => {
      const result = assess(target, source);
      const expected = to > from ? "upgrade" : to < from ? "downgrade" : "same-version";
      assert.equal(result.direction, expected, `${source} -> ${target}`);
      assert.deepEqual(result.releaseLinesCrossed, to > from ? ids.slice(from + 1, to + 1) : []);
    });
  });
});

test("lists the intermediate release lines between exact versions", () => {
  const result = assess("22.15.0", "14.21.3");
  assert.deepEqual(result.releaseLinesCrossed, ["15", "16", "17", "18", "19", "20", "21", "22"]);
  assert.equal(result.existence, "published");
});

test("distinguishes direction within one release line", () => {
  assert.equal(assess("18.20.1", "18.19.0").direction, "upgrade");
  assert.equal(assess("18.19.0", "18.20.1").direction, "downgrade");
  assert.equal(assess("18.20.1", "18").direction, "same-line");
  assert.equal(assess("18", undefined).direction, "source-unknown");
});

test("reports support status for the given date", () => {
  const phases = { 14: "end-of-life", 22: "maintenance", 24: "maintenance", 26: "active-lts", 27: "not-yet-released", 40: "unknown", 0.11: "unknown" };
  for (const [target, phase] of Object.entries(phases)) {
    assert.equal(assess(target).lifecycle, phase, target);
  }
  const line = catalog.lineOf(parseNodeVersion("22"));
  assert.equal(catalog.lifecycle(line, new Date("2024-05-01")), "current");
  assert.equal(catalog.lifecycle(line, new Date("2027-04-30")), "end-of-life");
});

test("matches locally installed runtimes by the precision requested", () => {
  const local = runtimes("22.15.0", "18.20.1");
  assert.equal(assess("22", "18", local).localRuntimes.length, 1);
  assert.equal(assess("22.15.0", "18", local).localRuntimes.length, 1);
  const missing = assess("22.14.0", "18", local);
  assert.deepEqual(missing.localRuntimes, []);
  assert.match(missing.notices.join(), /runtime validation is not/);
});

test("rejects malformed catalogs", () => {
  const valid = { schemaVersion: 1, technology: "nodejs", retrievedOn: "2026-01-01", lines: [{ id: "22", releases: ["22.0.0"] }] };
  assert.equal(LocalReleaseCatalog.parse(valid).lines.length, 1);
  for (const change of [
    { schemaVersion: 2 },
    { technology: "react" },
    { retrievedOn: "yesterday" },
    { lines: [] },
    { lines: [{ id: "22", releases: ["21.0.0"] }] },
    { lines: [{ id: "22", releases: [], end: "soon" }] },
    { lines: [valid.lines[0], valid.lines[0]] },
  ]) {
    assert.throws(() => LocalReleaseCatalog.parse({ ...valid, ...change }), Error, JSON.stringify(change));
  }
});
