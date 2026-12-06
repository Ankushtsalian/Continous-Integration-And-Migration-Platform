const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { loadRulePack, loadKnowledge } = require("../../out/rules/loader/rulePackLoader.js");
const { parseRulePack } = require("../../out/rules/loader/rulePackParser.js");
const { appliesBetween, hasReached, isInEffect } = require("../../out/rules/matcher/versionWindow.js");
const { detectInProject } = require("../../out/rules/matcher/projectDetectors.js");
const { RuleRegistry } = require("../../out/rules/registry/RuleRegistry.js");
const { createPack, rulesPath, temporaryWorkspace } = require("../helpers.cjs");

test("a backported change is decided per release line", () => {
  const firsts = ["24.0.0", "22.14.0"];
  const expected = {
    "22.13.1": false,
    "22.14.0": true,
    "23.11.1": false,
    "24.0.0": true,
    "26.0.0": true,
    "20.19.0": false,
  };
  for (const [version, reached] of Object.entries(expected)) {
    assert.equal(hasReached(version, firsts), reached, version);
  }
  assert.equal(hasReached("0.12.0", ["0.11.15"]), true);
  assert.equal(hasReached("0.10.48", ["0.11.15"]), false);
});

test("a change that was taken back applies only to the releases in between", () => {
  const rule = { effectiveIn: ["18.0.0"], until: ["18.4.0"] };
  assert.equal(isInEffect(rule, "18.3.0"), true);
  assert.equal(isInEffect(rule, "18.4.0"), false);
  assert.equal(isInEffect(rule, "20.0.0"), false);
  assert.equal(appliesBetween(rule, "16.20.2", "18.0.0"), true);
  assert.equal(appliesBetween(rule, "16.20.2", "20.0.0"), false);
});

test("a rule does not apply when the source already has the change", () => {
  assert.equal(appliesBetween({ effectiveIn: ["17.0.0"] }, "18.0.0", "22.0.0"), false);
  assert.equal(appliesBetween({ effectiveIn: ["17.0.0"] }, "16.0.0", "22.0.0"), true);
  assert.equal(appliesBetween({ effectiveIn: ["23.0.0"] }, "16.0.0", "22.0.0"), false);
});

test("the registry orders by severity, with requirements first, and drops superseded rules", () => {
  const registry = new RuleRegistry([
    parseRulePack(
      createPack("a", [
        { id: "info", severity: "info" },
        { id: "breaking", severity: "breaking", requires: ["info"] },
        { id: "warning", severity: "warning" },
        { id: "weaker", severity: "breaking" },
        { id: "stronger", severity: "breaking", supersedes: ["weaker"] },
        { id: "later", severity: "breaking", effectiveIn: ["22.0.0"], supersedes: ["warning"] },
      ]),
    ),
  ]);
  const ids = (source, target) => registry.match(source, target).rules.map((rule) => rule.id);
  assert.deepEqual(ids("16.0.0", "18.0.0"), ["info", "breaking", "stronger", "warning"]);
  assert.deepEqual(ids("16.0.0", "22.0.0"), ["info", "breaking", "later", "stronger"]);
});

test("the registry reports a conflict once, and only when both rules apply", () => {
  const registry = new RuleRegistry([
    parseRulePack(
      createPack("a", [
        { id: "one", conflictsWith: ["two"] },
        { id: "two", conflictsWith: ["one"], effectiveIn: ["20.0.0"] },
      ]),
    ),
  ]);
  assert.equal(registry.match("16.0.0", "18.0.0").conflicts.length, 0);
  assert.equal(registry.match("16.0.0", "20.0.0").conflicts.length, 1);
});

test("the registry rejects duplicates, unknown references and circular requirements", () => {
  const create = (...packs) => () => new RuleRegistry(packs.map(parseRulePack));
  assert.throws(create(createPack("a", []), createPack("a", [])), /loaded twice/);
  assert.throws(create(createPack("a", [{ id: "x" }]), createPack("b", [{ id: "x" }])), /defined in both a and b/);
  assert.throws(create(createPack("a", [{ id: "x", requires: ["y"] }])), /refers to y/);
  assert.throws(create(createPack("a", [{ id: "x", supersedes: ["x"] }])), /refers to x/);
  assert.throws(
    create(createPack("a", [{ id: "x", requires: ["y"] }, { id: "y", requires: ["x"] }])),
    /circular requirement/,
  );
});

test("malformed packs are rejected with the rule that is wrong", () => {
  for (const [change, message] of [
    [{ effectiveIn: ["17"] }, /exact releases/],
    [{ effectiveIn: ["27.0.0-alpha.0"] }, /exact releases/],
    [{ effectiveIn: [] }, /list/],
    [{ severity: "fatal" }, /severity/],
    [{ title: "" }, /title/],
    [{ detection: { kind: "regex", pattern: ".*" } }, /unsupported kind/],
    [{ detection: { kind: "dependency", package: "x", versions: "nope" } }, /version range/],
    [{ transformation: { kind: "script", guidance: "x" } }, /transformation/],
    [{ references: [] }, /references/],
  ]) {
    assert.throws(() => parseRulePack(createPack("a", [{ id: "bad-rule", ...change }])), message);
    assert.throws(() => parseRulePack(createPack("a", [{ id: "bad-rule", ...change }])), /bad-rule/);
  }
  assert.throws(() => parseRulePack({ kind: "other" }), /not a version 1 rule pack/);
  assert.throws(() => parseRulePack({ ...createPack("a", []), technology: "react" }), /not for Node\.js/);
});

test("adding a file adds its rules, and a bad file is named", async (context) => {
  const root = await temporaryWorkspace(context, {
    "one/a.json": JSON.stringify(createPack("a", [{ id: "x" }])),
    "two/b.json": JSON.stringify(createPack("b", [{ id: "y" }])),
    "releases/ignored.json": "{}",
    "bad/broken.txt": "{",
  });
  const { packs } = await loadKnowledge(root);
  assert.deepEqual(packs.map((pack) => pack.id), ["a", "b"]);
  await assert.rejects(loadRulePack(path.join(root, "bad/broken.txt")), /broken\.txt: It is not valid JSON/);
});

const emptyProject = {
  runtimeFlags: [],
  nodeCommands: [],
  exportFolderMappings: [],
  nativeDependencies: [],
  tools: [],
  files: { lockfiles: [], configurationFiles: [] },
  dependencies: {
    source: "lockfile",
    files: ["package-lock.json"],
    complete: true,
    versionsComplete: true,
    packages: [],
    oldNpmLockfiles: [],
  },
};

/** A project that uses exactly what a detection looks for. */
function projectUsing(detection) {
  switch (detection.kind) {
    case "runtime-flag":
      return { runtimeFlags: [{ flag: detection.flags[0], locations: ["package.json (scripts.start)"], files: ["package.json"] }] };
    case "dependency":
      return {
        dependencies: {
          ...emptyProject.dependencies,
          packages: [{ name: detection.package, version: "4.46.0", direct: true }],
        },
      };
    case "native-addon":
      return { nativeDependencies: [{ name: "addon", certainty: "likely", evidence: "x" }] };
    case "old-npm-lockfile":
      return { dependencies: { ...emptyProject.dependencies, oldNpmLockfiles: ["package-lock.json"] } };
    case "tool":
      return { tools: [{ name: detection.name, evidence: ["package.json"] }] };
    case "project-file":
      return { files: { lockfiles: [detection.names[0]], configurationFiles: [] } };
    case "node-command":
      return { nodeCommands: [{ command: detection.commands[0], file: "package.json", location: "package.json (scripts.debug)" }] };
    case "package-exports":
      return { exportFolderMappings: [{ file: "package.json", key: "./features/" }] };
  }
}

test("metadata of an older CIMP leaves the new project checks open instead of reporting nothing", () => {
  const { nodeCommands, exportFolderMappings, ...older } = emptyProject;
  assert.equal(detectInProject({ kind: "node-command", commands: ["debug"] }, older).status, "not-checked");
  assert.equal(detectInProject({ kind: "package-exports", check: "folder-mapping" }, older).status, "not-checked");
});

test("every bundled rule that reads project files has a positive and a negative case", async () => {
  const rules = (await loadKnowledge(rulesPath)).packs.flatMap((pack) => pack.rules);
  let checked = 0;
  for (const { id, detection } of rules) {
    const used = projectUsing(detection);
    if (used) {
      const positive = detectInProject(detection, { ...emptyProject, ...used });
      assert.equal(positive.status, "affected", id);
      assert.ok(positive.evidence.length > 0, id);
      assert.equal(detectInProject(detection, emptyProject).status, "not-found", id);
      checked += 1;
    } else {
      const status = detection.kind === "manual" ? "review" : "not-checked";
      assert.equal(detectInProject(detection, emptyProject).status, status, id);
    }
  }
  assert.ok(checked > 30);
});

test("missing dependency data leads to review, not to a clean result", () => {
  const project = { ...emptyProject, dependencies: { source: "none", files: [], complete: false, versionsComplete: false, packages: [], oldNpmLockfiles: [] } };
  assert.equal(detectInProject({ kind: "native-addon" }, project).status, "review");
  assert.equal(detectInProject({ kind: "dependency", package: "webpack", versions: "<5" }, project).status, "review");
});

test("fixed dependency versions and differently written flags are handled", () => {
  const webpack = { kind: "dependency", package: "webpack", versions: "<4.47.0 || >=5.0.0 <5.61.0" };
  const withVersion = (version) => ({
    ...emptyProject,
    dependencies: { ...emptyProject.dependencies, packages: [{ name: "webpack", version, direct: true }] },
  });
  for (const [version, status] of [
    ["4.46.0", "affected"],
    ["4.47.0", "not-found"],
    ["5.60.0", "affected"],
    ["5.61.0", "not-found"],
  ]) {
    assert.equal(detectInProject(webpack, withVersion(version)).status, status, version);
  }
  const flags = [{ flag: "--trace_atomics_wait", locations: ["x"], files: ["package.json"] }];
  assert.equal(
    detectInProject({ kind: "runtime-flag", flags: ["--trace-atomics-wait"] }, { ...emptyProject, runtimeFlags: flags }).status,
    "affected",
  );
});
