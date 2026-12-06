// After Auto-fix or Claude changes files, only the tests that load them run, and what fails goes back to Claude.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { createTaskList, readTestFiles } = require("../../out/core/handoff/claudeTasks.js");
const { writeTaskFolder } = require("../../out/core/handoff/TaskFolder.js");
const { handoverFolder } = require("../../out/core/handoff/answers.js");
const { renderDashboard } = require("../../out/providers/dashboard/dashboardView.js");
const { parseNodeVersion } = require("../../out/core/version-management/nodeVersionParser.js");
const { findTestRunner, relatedTests, runTests } = require("../../out/validation/relatedTests.js");
const { runProcess } = require("../../out/validation/processRunner.js");
const { createSession, repositoryRoot, temporaryWorkspace } = require("../helpers.cjs");

const CURRENT = process.versions.node;
const real = { runtimes: [{ version: parseNodeVersion(CURRENT), origin: "PATH", executable: process.execPath }], warnings: [] };
const links = (importedBy) => ({ importedBy: new Map(Object.entries(importedBy)), tested: new Set(), hasTests: true });

// The test reads the source, so it fails once Auto-fix replaced util.isArray.
const FAILS_AFTER_FIX = `const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
require("../src/list.js");
test("uses util", () => assert.match(fs.readFileSync(__dirname + "/../src/list.js", "utf8"), /util\\.isArray/));
`;
const PROJECT = {
  "package.json": JSON.stringify({ name: "app", scripts: { test: "node --test" } }),
  ".nvmrc": "14.21.3",
  "src/list.js": 'module.exports = require("util").isArray([]);\n',
  "src/other.js": "module.exports = 1;\n",
  "test/list.test.js": FAILS_AFTER_FIX,
  "test/other.test.js": 'require("node:test")("other", () => require("../src/other.js"));\n',
};

async function autoFixed(context, probe = real) {
  const root = await temporaryWorkspace(context, PROJECT);
  const team = await temporaryWorkspace(context, {});
  const { session } = await createSession({
    storage: await temporaryWorkspace(context, {}),
    runtimeProbe: { probe: async () => probe },
    handoverFolder: (workspaceRoot) => handoverFolder(team, workspaceRoot),
  });
  await session.analyze(root);
  session.setTarget(CURRENT);
  const ids = session.state.codeChanges.filter(({ change }) => change.file === "src/list.js").map(({ change }) => change.id);
  assert.ok(ids.length > 0, "Auto-fix has a change for util.isArray");
  session.decide(ids, "approved", ids);
  await session.applyApproved(ids);
  return { root, session };
}

test("the tests of a changed file are those that load it, directly or through other files", () => {
  const graph = links({ "src/a.js": ["src/b.js"], "src/b.js": ["test/b.test.js", "src/c.js"], "src/c.js": ["src/a.js"] });
  assert.deepEqual(relatedTests(["src/a.js"], graph), ["test/b.test.js"]);
  assert.deepEqual(relatedTests(["test/x.spec.ts"], graph), ["test/x.spec.ts"], "a changed test runs itself");
  assert.deepEqual(relatedTests(["src/other.js"], graph), []);
  assert.deepEqual(relatedTests(["src/a.js"], undefined), []);
});

test("Jest's report names the failed files, and a runner that says nothing fails them all", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": JSON.stringify({ scripts: { test: "jest" } }),
    // Prints a report for the files it got, with the first one failed.
    "node_modules/jest/bin/jest.js": `const files = process.argv.slice(process.argv.indexOf("--runTestsByPath") + 1);
if (files.includes("crash.test.js")) process.exit(1);
console.log("noise");
console.log(JSON.stringify({ testResults: files.map((file, index) => ({ name: require("path").resolve(file), status: index === 0 ? "failed" : "passed" })) }));
process.exit(1);`,
  });
  const runner = await findTestRunner(root, "", "jest --coverage");
  assert.equal(runner.name, "Jest");
  const run = (files) => runTests({ root, directory: "", files, runner, executable: process.execPath, run: runProcess });
  assert.deepEqual((await run(["a.test.js", "b.test.js"])).failed, ["a.test.js"]);
  assert.deepEqual((await run(["crash.test.js", "b.test.js"])).failed, ["b.test.js", "crash.test.js"]);
  assert.equal(await findTestRunner(root, "", "vitest"), undefined, "a runner that the script names must be installed");
  assert.equal((await findTestRunner(root, "", "node --test")).name, "Node.js test runner");
});

test("after Auto-fix, only the tests that load the changed file run, and the full validation stays", async (context) => {
  const { session } = await autoFixed(context);
  const checks = await session.listValidationChecks();
  assert.ok(checks.some(({ id, selectable }) => id === "changed-tests" && selectable));
  const state = await session.runChangedTests();
  assert.equal(state.validation, undefined, "a full validation was not replaced");
  const [result] = state.changedTests.results;
  assert.equal(result.status, "failed");
  assert.match(result.detail, /^1 of 1 test files failed\. Node\.js test runner on Node\.js /);
  assert.deepEqual(result.problems, [{ code: "test failed", file: "test/list.test.js" }]);

  // Kept when the code changes, because the work for Claude comes from it.
  await session.analyze(state.workspaceRoot);
  assert.equal(session.state.changedTests.results[0].status, "failed");
  const sections = renderDashboard({ state: session.state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true } });
  assert.match(sections.tests, /Tests of changed files/);
  assert.match(sections.tests, /Fix 1 failing test file with Claude/);
  assert.doesNotMatch(sections.tests, /other\.test\.js/);
});

test("Claude gets the failing tests, and its check runs them again before DONE", async (context) => {
  const { root, session } = await autoFixed(context);
  await session.runChangedTests();
  const list = createTaskList(session.state);
  assert.match(list.content, /^## Failing tests$/m);
  assert.match(list.content, /^- \[ \] T\d+ `test` test\/list\.test\.js fails after the changes$/m);
  assert.deepEqual(readTestFiles(list.content), ["test/list.test.js"]);

  // Only the test task, already ticked, so that the check reaches the tests.
  const [header, tests] = list.content.split("\n");
  const content = `${header}\n${tests}\n# Node.js 14.21.3 to ${CURRENT}: 1 task\n\n- [x] T1 \`test\` (looked at it) test/list.test.js fails after the changes\n`;
  const folder = session.state.handoverFolder;
  const program = { runtime: process.execPath, script: path.join(repositoryRoot, "dist", "check.js"), storage: path.join(root, "no-packs"), testRuntime: process.execPath };
  await writeTaskFolder(folder, root, { file: "tasks-test.md", content, count: 1, prompt: "" }, program);
  const check = () => spawnSync(process.execPath, [path.join(folder, "check.cjs"), "tasks-test.md"], { encoding: "utf8" });

  const failing = check();
  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /^TEST FAILED test\/list\.test\.js\. See why: node --test test\/list\.test\.js$/m);
  assert.doesNotMatch(failing.stdout, /other\.test\.js/);

  fs.writeFileSync(path.join(root, "test/list.test.js"), FAILS_AFTER_FIX.replace("util\\.isArray", "Array\\.isArray"));
  const done = check();
  assert.equal(done.status, 0, done.stdout);
  assert.match(done.stdout, /^DONE\./);
});

test("a task list cannot make the check run files outside the project", () => {
  const line = (files) => `<!-- cimp-tasks scope=manual -->\n<!-- cimp-tests ${encodeURIComponent(JSON.stringify(files))} -->\n`;
  assert.deepEqual(readTestFiles(line(["a.test.js", "../x.test.js", "/etc/x.test.js", "C:/x.test.js", "a\\..\\b.js", 3])), ["a.test.js"]);
  assert.deepEqual(readTestFiles("<!-- cimp-tasks scope=manual -->\n<!-- cimp-tests %7Bbroken -->\n"), []);
  assert.deepEqual(readTestFiles("# no header\n"), []);
});

test("without the target runtime nothing counts as a run, and the dashboard says what to install", async (context) => {
  const { session } = await autoFixed(context, { runtimes: [], warnings: [] });
  const state = await session.runChangedTests();
  assert.equal(state.changedTests, undefined, "a check that could not run is not a last run");
  const { tests } = renderDashboard({ state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true } });
  assert.match(tests, /run only on Node\.js [\d.]+, the target version, and it is not installed/);
  assert.doesNotMatch(tests, /Run tests of changed files|Last run/);
});
