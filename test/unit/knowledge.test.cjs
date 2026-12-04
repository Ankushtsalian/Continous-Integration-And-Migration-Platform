// Checks the bundled facts against each other and against the Node.js that runs the tests.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { before, test } = require("node:test");
const { appliesBetween, isInEffect } = require("../../out/rules/matcher/versionWindow.js");
const { createPlanner } = require("../helpers.cjs");

let catalog;
let registry;
let releases;
before(async () => {
  const created = await createPlanner();
  registry = created.registry;
  catalog = created.assessor.catalog;
  releases = catalog.lines.flatMap((line) => line.releases);
});

test("every release named by a rule was published", () => {
  const published = new Set(releases);
  for (const rule of registry.rules) {
    for (const version of [...rule.effectiveIn, ...(rule.until ?? [])]) {
      // Node.js 1 to 3 were io.js, which the catalog does not list.
      if (!/^[1-3]\./.test(version)) {
        assert.ok(published.has(version) || /^0\.[0-9]\./.test(version), `${rule.id} names ${version}`);
      }
    }
  }
});

test("descriptions are complete and promise no automation", () => {
  for (const { id, description } of registry.rules) {
    assert.doesNotMatch(description, /[:,]$/, id);
    assert.doesNotMatch(description, /automated migration|npx /i, id);
  }
});

test("every rule applies when its first release is crossed and not afterwards", () => {
  for (const rule of registry.rules) {
    for (const first of rule.effectiveIn) {
      const index = releases.indexOf(first);
      const previous = releases[index - 1];
      if (index > 0 && !isInEffect(rule, previous)) {
        assert.equal(appliesBetween(rule, previous, first), true, `${rule.id} at ${first}`);
      }
      assert.equal(appliesBetween(rule, first, first), false, rule.id);
    }
  }
});

test("known facts are present", () => {
  const ids = (source, target) => new Set(registry.match(source, target).rules.map((rule) => rule.id));
  const upgrade = ids("14.21.3", "22.15.0");
  for (const id of [
    "unhandled-rejections-throw",
    "openssl-3",
    "dns-verbatim-order",
    "http-request-timeout",
    "http-keep-alive-default",
    "import-assertions-removed",
    "flag-removed-experimental-policy",
    "DEP0106-removed", // crypto.createCipher
    "native-abi-127",
  ]) {
    assert.ok(upgrade.has(id), id);
  }
  assert.ok(!upgrade.has("openssl-security-level-2"), "OpenSSL 3.5 arrived in 22.20.0");
  assert.ok(ids("14.21.3", "22.20.0").has("openssl-security-level-2"));
  assert.ok(!upgrade.has("DEP0018-removed"), "covered by the curated rule");
  assert.ok(!upgrade.has("native-abi-120"), "only the last ABI matters in a direct upgrade");
  assert.ok(!ids("18.20.0", "22.15.0").has("openssl-3"));
});

test("component versions follow the exact release", () => {
  const at = (line, release) =>
    catalog.lines
      .find((entry) => entry.id === line)
      .components.filter((entry) => entry.since.localeCompare(release, undefined, { numeric: true }) <= 0)
      .at(-1);
  assert.equal(at("22", "22.15.0").openssl, "3.0");
  assert.equal(at("22", "22.20.0").openssl, "3.5");
  assert.equal(at("14", "14.21.3").abi, "83");
});

test("the Node.js running these tests agrees with the catalog and the removed flags", (context) => {
  const version = process.versions.node;
  if (!releases.includes(version)) {
    context.skip(`Node.js ${version} is not in the catalog.`);
    return;
  }
  const line = catalog.lines.find((entry) => entry.id === version.split(".")[0]);
  const components = line.components
    .filter((entry) => entry.since.localeCompare(version, undefined, { numeric: true }) <= 0)
    .at(-1);
  assert.equal(components.abi, process.versions.modules);
  assert.ok(process.versions.v8.startsWith(`${components.v8}.`));
  assert.ok(process.versions.openssl.startsWith(`${components.openssl}.`));

  const { NODE_OPTIONS: _ignored, ...env } = process.env;
  for (const rule of registry.rules.filter((item) => item.id.startsWith("flag-removed-") && isInEffect(item, version))) {
    const [flag] = rule.detection.flags;
    const { status, stderr } = spawnSync(process.execPath, [flag, "-e", "0"], { env, encoding: "utf8" });
    assert.equal(status, 9, `${flag} should be rejected: ${stderr}`);
  }
});
