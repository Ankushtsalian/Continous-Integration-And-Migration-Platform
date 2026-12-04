const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { ProjectDiscovery } = require("../../out/core/project-discovery/ProjectDiscovery.js");
const { WorkspaceReader } = require("../../out/core/workspace/WorkspaceReader.js");
const { fixture, temporaryWorkspace } = require("../helpers.cjs");

const discover = async (root, limits) => new ProjectDiscovery(limits).discover(await WorkspaceReader.open(root));

test("describes the project structure, tools, flags and native dependencies", async () => {
  const metadata = await discover(fixture("consistent-node14"));

  assert.equal(metadata.projectName, "orders-service");
  assert.equal(metadata.projectRoot, "");
  assert.deepEqual(metadata.packageManifest, {
    found: true,
    name: "orders-service",
    scripts: ["start", "build", "test"],
    dependencyCount: 5,
  });
  assert.deepEqual(metadata.languages, { JavaScript: 2 });
  assert.deepEqual(metadata.files.lockfiles, ["package-lock.json"]);
  assert.deepEqual(metadata.files.sourceDirectories, ["src"]);
  assert.deepEqual(metadata.files.testDirectories, ["test"]);
  assert.deepEqual(metadata.files.runtimeConfigFiles, [
    { path: ".github/workflows/ci.yml", kind: "github-actions" },
    { path: ".nvmrc", kind: "nvmrc" },
    { path: "Dockerfile", kind: "dockerfile" },
    { path: "package.json", kind: "package-json" },
  ]);
  assert.deepEqual(
    metadata.tools.map((tool) => [tool.name, tool.declaredRange]),
    [
      ["TypeScript", "~4.9.5"],
      ["Webpack", "^4.46.0"],
      ["Jest", "^27.0.0"],
      ["Node.js test runner", undefined],
    ],
  );
  assert.deepEqual(metadata.runtimeFlags, [
    { flag: "--max-old-space-size", locations: ["package.json (scripts.start)"] },
    { flag: "--openssl-legacy-provider", locations: ["package.json (scripts.build)"] },
    { flag: "--test", locations: ["package.json (scripts.test)"] },
    { flag: "--trace-warnings", locations: ["Dockerfile:7"] },
    { flag: "-r", locations: ["package.json (scripts.start)"] },
  ]);
  assert.deepEqual(
    metadata.nativeDependencies.map((item) => [item.name, item.version, item.certainty]),
    [
      ["bcrypt", "5.0.1", "likely"],
      ["core-js", "3.20.0", "possible"],
    ],
  );
  assert.deepEqual(metadata.warnings, []);
});

test("does not descend into dependencies or build output", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": "{}",
    "node_modules/dep/package.json": "{}",
    "node_modules/dep/index.js": "",
    "dist/bundle.js": "",
    "src/a.ts": "",
  });
  const metadata = await discover(root);
  assert.deepEqual(metadata.packageDirectories, [""]);
  assert.deepEqual(metadata.languages, { TypeScript: 1 });
  assert.deepEqual(metadata.files.buildDirectories, ["dist"]);
});

test("lists secret files by name and keeps them out of every other list", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": "{}",
    ".env": "TOKEN=do-not-leak",
    ".env.production": "TOKEN=do-not-leak",
    ".npmrc": "//registry/:_authToken=do-not-leak",
    "certs/server.key": "do-not-leak",
    "config/secrets.yml": "do-not-leak",
    "src/secrets.ts": "",
  });
  const metadata = await discover(root);
  assert.deepEqual(metadata.files.excludedSecretFiles, [
    ".env",
    ".env.production",
    ".npmrc",
    "certs/server.key",
    "config/secrets.yml",
  ]);
  assert.deepEqual(metadata.languages, { TypeScript: 1 });
  assert.doesNotMatch(JSON.stringify(metadata), /do-not-leak/);
});

test("does not follow links out of the workspace", async (context) => {
  const outside = await temporaryWorkspace(context, { "outside.ts": "", "package.json": '{"name":"outside"}' });
  const root = await temporaryWorkspace(context, { "package.json": "{}" });
  // Junctions need no special permission on Windows.
  await fs.symlink(outside, path.join(root, "linked"), "junction");
  const metadata = await discover(root);
  assert.deepEqual(metadata.languages, {});
  assert.deepEqual(metadata.packageDirectories, [""]);
});

test("a folder past the depth limit does not hide the rest of the project", async (context) => {
  const root = await temporaryWorkspace(context, { "a/b/c/deep.ts": "", "z/shallow.ts": "", "package.json": "{}" });
  const metadata = await discover(root, { maxFiles: 100, maxDepth: 1 });
  assert.equal(metadata.truncated, true);
  assert.deepEqual(metadata.languages, { TypeScript: 1 });
  assert.match(metadata.warnings.join(), /nested more than 1 levels/);
});

test("reports when the file limit makes results incomplete", async (context) => {
  const root = await temporaryWorkspace(context, { "a.js": "", "b.js": "", "c.js": "", "package.json": "{}" });
  const metadata = await discover(root, { maxFiles: 2, maxDepth: 5 });
  assert.equal(metadata.scannedFileCount, 2);
  assert.equal(metadata.truncated, true);
});

test("malformed package.json produces a warning without quoting its content", async (context) => {
  const root = await temporaryWorkspace(context, { "package.json": '{"token": do-not-leak}' });
  const metadata = await discover(root);
  assert.equal(metadata.packageManifest.found, true);
  assert.deepEqual(metadata.warnings, ["package.json was skipped: invalid JSON."]);
});

test("uses the only package when it is in a subfolder, and warns when there are several", async (context) => {
  const single = await temporaryWorkspace(context, { "app/package.json": '{"name":"only"}' });
  assert.equal((await discover(single)).projectRoot, "app");

  const several = await temporaryWorkspace(context, { "a/package.json": "{}", "b/package.json": "{}" });
  const metadata = await discover(several);
  assert.equal(metadata.projectRoot, "");
  assert.equal(metadata.packageManifest.found, false);
  assert.match(metadata.warnings.join(), /2 were found in subfolders/);
});

test("says when native dependencies could not be checked", async (context) => {
  const yarn = await temporaryWorkspace(context, { "package.json": "{}", "yarn.lock": "" });
  assert.match((await discover(yarn)).warnings.join(), /only npm lockfiles/);
  const version1 = await temporaryWorkspace(context, {
    "package.json": "{}",
    "package-lock.json": '{"lockfileVersion":1,"dependencies":{}}',
  });
  assert.match((await discover(version1)).warnings.join(), /version 1 format/);
});

test("can be cancelled", async () => {
  const files = await WorkspaceReader.open(fixture("consistent-node14"));
  await assert.rejects(new ProjectDiscovery().discover(files, AbortSignal.abort()), { name: "AbortError" });
});
