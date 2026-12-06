const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { ProjectDiscovery } = require("../../out/core/project-discovery/ProjectDiscovery.js");
const { WorkspaceReader } = require("../../out/core/workspace/WorkspaceReader.js");
const { createSession, fixture, temporaryWorkspace } = require("../helpers.cjs");

const discover = async (root, limits) => new ProjectDiscovery(limits).discover(await WorkspaceReader.open(root));

test("describes the project structure, tools, flags and native dependencies", async () => {
  const metadata = await discover(fixture("consistent-node14"));

  assert.equal(metadata.projectName, "orders-service");
  assert.deepEqual(metadata.analyzedPackages, [""]);
  assert.deepEqual(metadata.packageManifest, {
    found: true,
    name: "orders-service",
    scripts: ["start", "build", "test"],
    dependencyCount: 5,
  });
  assert.deepEqual(metadata.languages, { JavaScript: 3 });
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
    { flag: "--max-old-space-size", locations: ["package.json (scripts.start)"], files: ["package.json"] },
    { flag: "--openssl-legacy-provider", locations: ["package.json (scripts.build)"], files: ["package.json"] },
    { flag: "--test", locations: ["package.json (scripts.test)"], files: ["package.json"] },
    { flag: "--trace-warnings", locations: ["Dockerfile:7"], files: ["Dockerfile"] },
    { flag: "-r", locations: ["package.json (scripts.start)"], files: ["package.json"] },
  ]);
  assert.deepEqual(
    metadata.nativeDependencies.map((item) => [item.name, item.version, item.certainty]),
    // The install script of core-js prints a message and builds nothing.
    [["bcrypt", "5.0.1", "likely"]],
  );
  assert.deepEqual(metadata.warnings, []);
});

test("finds node debug in scripts and folder mappings in exports and imports", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": JSON.stringify({
      name: "app",
      scripts: { debug: "node --inspect-port=9230 debug index.js", start: "node index.js" },
      exports: { ".": "./index.js", "./features/": "./features/", "./lib/*": { require: "./lib/*.js" } },
      imports: { "#internal/": { node: "./src/internal/" } },
    }),
    "index.js": "",
  });
  const metadata = await discover(root);
  assert.deepEqual(metadata.nodeCommands, [{ command: "debug", file: "package.json", location: "package.json (scripts.debug)" }]);
  assert.deepEqual(metadata.exportFolderMappings, [
    { file: "package.json", key: "./features/" },
    { file: "package.json", key: "#internal/" },
  ]);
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
    "src/secrets.ts": "do-not-leak",
    "src/index.ts": "",
  });
  const metadata = await discover(root);
  assert.deepEqual(metadata.files.excludedSecretFiles, [
    ".env",
    ".env.production",
    ".npmrc",
    "certs/server.key",
    "config/secrets.yml",
    "src/secrets.ts",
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

test("analyzes every package when there is none at the root", async (context) => {
  const single = await temporaryWorkspace(context, { "app/package.json": '{"name":"only"}' });
  assert.deepEqual((await discover(single)).analyzedPackages, ["app"]);

  const several = await temporaryWorkspace(context, {
    "backend/package.json": '{"scripts":{"test":"node --test"},"devDependencies":{"jest":"29"}}',
    "backend/index.js": "",
    "frontend/package.json": '{"scripts":{"build":"vite build"}}',
    "frontend/main.js": "",
  });
  const metadata = await discover(several);
  assert.deepEqual(metadata.analyzedPackages, ["backend", "frontend"]);
  assert.equal(metadata.packageManifest.found, true);
  assert.deepEqual(metadata.packageManifest.scripts, ["test", "build"]);
  assert.deepEqual(metadata.files.sourceFiles, ["backend/index.js", "frontend/main.js"]);
  assert.deepEqual(metadata.tools.map((tool) => [tool.name, tool.evidence[0]]), [
    ["Jest", "backend/package.json (dependency)"],
    ["Node.js test runner", "backend/package.json (scripts.test)"],
  ]);
});

test("can be cancelled", async () => {
  const files = await WorkspaceReader.open(fixture("consistent-node14"));
  await assert.rejects(new ProjectDiscovery().discover(files, AbortSignal.abort()), { name: "AbortError" });
});

test("findings cover every package, and samples are left out and mentioned", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": '{"name":"root","workspaces":["packages/*"]}',
    ".nvmrc": "18.20.4",
    "packages/a/package.json": '{"name":"a"}',
    "packages/a/index.js": "require('util').isDate(1);",
    "test/fixtures/old/package.json": "{}",
    "test/fixtures/old/index.js": "require('util').isDate(1);",
  });
  const { session } = await createSession();
  const state = await session.analyze(root);
  session.setTarget("24");
  assert.equal(state.metadata.samplePackageSources, 1);
  const plan = session.state.planning.plans.direct;
  assert.ok(plan.knowledgeGaps.some((gap) => /1 source files belong to packages in test/.test(gap)));
  const finding = plan.stages[0].findings.find((item) => item.rule.id === "DEP0047-removed");
  assert.equal(finding.status, "affected");
  assert.deepEqual(session.state.codeChanges.map(({ change }) => change.file), ["packages/a/index.js"]);
});
