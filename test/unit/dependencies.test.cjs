const assert = require("node:assert/strict");
const { test } = require("node:test");
const { assessDependencies } = require("../../out/dependency/compatibility/assessDependencies.js");
const { ProjectDiscovery } = require("../../out/core/project-discovery/ProjectDiscovery.js");
const { WorkspaceReader } = require("../../out/core/workspace/WorkspaceReader.js");
const { temporaryWorkspace } = require("../helpers.cjs");

const discover = async (root) => new ProjectDiscovery().discover(await WorkspaceReader.open(root));
const manifest = (dependencies) => JSON.stringify({ name: "app", dependencies });

test("reads npm lockfiles, including nested and scoped packages", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": manifest({ "@scope/a": "1", b: "1" }),
    "package-lock.json": JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "app" },
        "packages/own": { version: "1.0.0" },
        "node_modules/own": { link: true, resolved: "packages/own" },
        "node_modules/@scope/a": { version: "1.2.3", engines: { node: ">=18" } },
        "node_modules/b": { version: "2.0.0", engines: ["node >= 0.8"] },
        "node_modules/b/node_modules/c": { version: "3.0.0", hasInstallScript: true },
      },
    }),
  });
  const { dependencies } = await discover(root);
  assert.equal(dependencies.complete, true);
  assert.deepEqual(dependencies.packages, [
    { name: "@scope/a", version: "1.2.3", direct: true, engines: ">=18" },
    { name: "b", version: "2.0.0", direct: true },
    {
      name: "c",
      version: "3.0.0",
      direct: false,
      native: { certainty: "possible", evidence: "package-lock.json: runs an install script" },
    },
  ]);
});

test("reads pnpm lockfile versions 5, 6 and 9", async (context) => {
  const lockfiles = {
    5: "lockfileVersion: 5.4\npackages:\n  /@s/a/1.2.3_peer@1.0.0:\n    engines: {node: '>=18'}\n  /b/2.0.0:\n    requiresBuild: true\n",
    6: "lockfileVersion: '6.0'\npackages:\n  /@s/a@1.2.3(peer@1.0.0):\n    engines: {node: '>=18'}\n  /b@2.0.0:\n    requiresBuild: true\n",
    9: "lockfileVersion: '9.0'\npackages:\n  '@s/a@1.2.3':\n    engines: {node: '>=18'}\n  b@2.0.0: {}\nsnapshots:\n  '@s/a@1.2.3(peer@1.0.0)': {}\n  b@2.0.0:\n    dependencies: {node-addon-api: 7.0.0}\n",
  };
  for (const [version, text] of Object.entries(lockfiles)) {
    const root = await temporaryWorkspace(context, { "package.json": manifest({ "@s/a": "1" }), "pnpm-lock.yaml": text });
    const { packages, complete } = (await discover(root)).dependencies;
    assert.equal(complete, true, version);
    assert.deepEqual(
      packages.map((item) => [item.name, item.version, item.direct, item.engines, item.native?.certainty]),
      [
        ["@s/a", "1.2.3", true, ">=18", undefined],
        ["b", "2.0.0", false, undefined, version === "9" ? "likely" : "possible"],
      ],
      version,
    );
  }
});

test("falls back to installed direct dependencies and says that the result is incomplete", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": manifest({ a: "1", missing: "1" }),
    "yarn.lock": "",
    "node_modules/a/package.json": JSON.stringify({ version: "1.0.0", engines: { node: "<17" }, scripts: { install: "x" } }),
    "node_modules/indirect/package.json": JSON.stringify({ version: "1.0.0" }),
  });
  const metadata = await discover(root);
  assert.equal(metadata.dependencies.source, "installed-packages");
  assert.equal(metadata.dependencies.complete, false);
  assert.deepEqual(metadata.dependencies.packages.map((item) => [item.name, item.engines]), [["a", "<17"]]);
  assert.match(metadata.warnings.join(), /Only 1 of 2 direct dependencies/);
});

test("says when dependencies could not be checked at all", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": manifest({ a: "1" }),
    "package-lock.json": '{"lockfileVersion":1,"dependencies":{}}',
  });
  const metadata = await discover(root);
  assert.equal(metadata.dependencies.source, "none");
  assert.equal(metadata.dependencies.complete, false);
  assert.match(metadata.warnings.join(), /lockfile version 1/);
  assert.match(metadata.warnings.join(), /Dependencies were not checked/);
});

test("separates excluded, allowed and unknown, and never turns unknown into allowed", () => {
  const item = (name, engines, direct = false) => ({ name, version: "1.0.0", direct, ...(engines ? { engines } : {}) });
  const result = assessDependencies(
    {
      source: "lockfile",
      file: "package-lock.json",
      complete: true,
      packages: [
        item("open", ">=10"),
        item("old", ">=8 <17", true),
        item("never", "^12"),
        item("silent", undefined, true),
        item("broken", "not a range", true),
      ],
    },
    "14.21.3",
    "22.15.0",
  );
  assert.deepEqual(result.counts, { excluded: 2, allowed: 1, unknown: 2 });
  assert.deepEqual(
    result.excluded.map((entry) => [entry.name, entry.direct, entry.alreadyExcluded]),
    [
      ["old", true, false],
      ["never", false, true],
    ],
  );
  assert.deepEqual(result.unknownDirect, ["broken 1.0.0", "silent 1.0.0"]);
});
