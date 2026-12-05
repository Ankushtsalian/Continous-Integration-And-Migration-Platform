const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { scanPath, toScanPath } = require("../../out/core/path-scan/pathScan.js");
const { uniqueFindings } = require("../../out/core/reporting/releaseImpact.js");
const { reviewedChanges } = require("../../out/models/migration.js");
const { renderDashboard } = require("../../out/providers/dashboard/dashboardView.js");
const { createTaskList } = require("../../out/core/handoff/claudeTasks.js");
const { checkTasks } = require("../../out/core/handoff/checkTasks.js");
const { readAnswers } = require("../../out/core/handoff/answers.js");
const { writeTaskFolder } = require("../../out/core/handoff/TaskFolder.js");
const { WorkspaceReader } = require("../../out/core/workspace/WorkspaceReader.js");
const { createPlanner, createSession, temporaryWorkspace } = require("../helpers.cjs");

const FILES = {
  "package.json": JSON.stringify({ name: "api", engines: { node: "14.21.3" } }),
  ".nvmrc": "14.21.3\n",
  "src/auth.js": "const util = require('util');\nconst crypto = require('crypto');\nutil.isString(a);\ncrypto.DEFAULT_ENCODING + key;\n",
  "src/auth-old/date.js": "const util = require('util');\nutil.isDate(a);\n",
  "src/clean.js": "module.exports = 1;\n",
  "src/broken.js": "const util = require('util'); util.isArray(;\n",
  "lib/url.js": "const url = require('url');\nurl.parse(a).port;\n",
};

async function analyzed(context) {
  const root = await temporaryWorkspace(context, {});
  const project = path.join(root, "project");
  for (const [name, content] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(project, name)), { recursive: true });
    await fs.writeFile(path.join(project, name), content);
  }
  const { session } = await createSession({ storage: path.join(root, "storage") });
  await session.analyze(project);
  session.setTarget("24");
  return { project, session };
}

const places = ({ state }) =>
  [...new Set(uniqueFindings(state.planning.plans.direct).flatMap(({ evidence }) => evidence.map(({ file, line }) => `${file}:${line}`)))].sort();
const changedFiles = ({ state }) => [...new Set(reviewedChanges(state).map(({ change }) => change.file))];

test("a typed path becomes relative, and one outside the project is refused", () => {
  const root = path.resolve("project");
  for (const input of ["src/auth.js", "./src/auth.js", " src/auth.js ", '"src/auth.js"', "src/auth.js:12", "src/auth.js:12:3", path.join(root, "src", "auth.js")]) {
    assert.equal(toScanPath(root, input), "src/auth.js", input);
  }
  assert.equal(toScanPath(root, "src/"), "src");
  assert.equal(toScanPath(root, "."), "");
  for (const input of ["..", "../project-2/a.js", path.resolve("other", "a.js"), `${root}-2`]) {
    assert.equal(toScanPath(root, input), undefined, input);
  }
});

test("a file scan has only the findings and changes of that file", async (context) => {
  const { session } = await analyzed(context);
  const scan = scanPath(session.state, "src/auth.js");
  assert.deepEqual(scan.files, ["src/auth.js"]);
  assert.deepEqual(places(scan), ["src/auth.js:3", "src/auth.js:4"]);
  assert.deepEqual(changedFiles(scan), ["src/auth.js"]);
  assert.ok(changedFiles({ state: session.state }).length > 1, "the state itself stays complete");
});

test("a folder has its own files only, and names what could not be analyzed", async (context) => {
  const { session } = await analyzed(context);
  const folder = scanPath(session.state, "src");
  assert.deepEqual(folder.files, ["src/auth-old/date.js", "src/auth.js", "src/broken.js", "src/clean.js"]);
  assert.deepEqual(places(folder), ["src/auth-old/date.js:2", "src/auth.js:3", "src/auth.js:4"]);
  assert.deepEqual(folder.skippedFiles.map(({ file }) => file), ["src/broken.js"]);
  assert.deepEqual(scanPath(session.state, "src/auth").files, [], "a part of a name is not a folder");
  assert.equal(scanPath(session.state, "SRC/Auth.js").path, "src/auth.js");
  assert.deepEqual(places(scanPath(session.state, "src/clean.js")), []);
  assert.deepEqual(changedFiles(scanPath(session.state, "")), changedFiles({ state: session.state }));
});

test("version files can be scanned too", async (context) => {
  const { session } = await analyzed(context);
  assert.deepEqual(changedFiles(scanPath(session.state, ".nvmrc")), [".nvmrc"]);
});

test("the dashboard fixes only the scanned path, and the result follows the project", async (context) => {
  const { project, session } = await analyzed(context);
  const show = (scannedPath, state = session.state) =>
    renderDashboard({ state: state ?? undefined, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true }, ...(scannedPath === undefined ? {} : { scannedPath }) });
  assert.match(show(undefined, null).scan, /id="scan-path"/, "a scan can be the first step");
  assert.match(show("src/missing.js").scan, /CIMP analyzes no file in src\/missing\.js/);
  assert.match(show("src/clean.js").findings, /Changes \(0\)/);
  assert.match(show("src").scan, /Not analyzed:[\s\S]*src\/broken\.js/);
  assert.doesNotMatch(show('<img src="x">').scan, /<img/);

  const limited = show("src/auth.js");
  assert.match(limited.changes, /src\/auth\.js/);
  assert.doesNotMatch(limited.findings + limited.changes, /date\.js|lib\/url\.js|\.nvmrc/);
  assert.doesNotMatch(limited.findings + limited.changes, /data-action="(?:approveAll|apply|previewApproved)"|data-action="autoFix" data-argument="null"/);
  assert.match(show().findings, /data-action="autoFix" data-argument="null"/, "without a scan, everything is as before");

  const [, argument] = /data-action="autoFix" data-argument="([^"]*)"/.exec(limited.changes);
  const { changeIds } = JSON.parse(argument.replaceAll("&quot;", '"'));
  session.decide(changeIds, "approved", changeIds);
  await session.applyApproved(changeIds);
  assert.match(await fs.readFile(path.join(project, "src/auth.js"), "utf8"), /typeof a === 'string'/);
  assert.equal(await fs.readFile(path.join(project, "src/auth-old/date.js"), "utf8"), FILES["src/auth-old/date.js"]);
  assert.equal(await fs.readFile(path.join(project, ".nvmrc"), "utf8"), FILES[".nvmrc"]);
  assert.equal(places(scanPath(session.state, "src/auth.js")).length, 1, "only the old encoding setting is left");
});

test("Claude gets everything that is open in the scanned path, and nothing else", async (context) => {
  const { project, session } = await analyzed(context);
  // The same problem outside the path must not keep the check from finishing.
  await fs.writeFile(path.join(project, "lib/cipher.js"), "require('crypto').DEFAULT_ENCODING + key;\n");
  await session.analyze(project);
  const limited = scanPath(session.state, "src").state;
  const list = createTaskList(limited, undefined, "src");
  assert.equal(list.count, 1);
  assert.match(list.content, /^- \[ \] T1 `DEP0091-removed` .*src\/auth\.js:4/m);
  assert.doesNotMatch(list.content, /lib\/|To search for/);
  assert.match(list.content, /Work only in `src`/);
  assert.match(list.prompt, /^[\w :./,-]+$/);
  assert.ok(list.prompt.includes(list.file) && list.file !== createTaskList(limited, "DEP0091-removed", "src").file);
  assert.ok(createTaskList(session.state).content.includes("lib/cipher.js"), "the list of the project stays complete");

  const { findings } = renderDashboard({ state: session.state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true }, scannedPath: "src" });
  assert.match(findings, /data-action="claude" data-argument="{&quot;path&quot;:&quot;src&quot;}"[^>]*>Fix 1 open issue with Claude</);
  assert.match(findings, /&quot;ruleId&quot;:&quot;DEP0091-removed&quot;,&quot;path&quot;:&quot;src&quot;/);

  const { registry } = await createPlanner();
  const ticked = list.content.replaceAll("- [ ]", "- [x]");
  const check = (usages) => checkTasks(ticked, usages, (id) => registry.sourceRulesFor(id), [], new Set(["DEP0091-removed"]));
  const early = check(session.state.sourceCode.usages);
  assert.match(early.output, /^STILL THERE T1 .*src\/auth\.js:4/);
  assert.doesNotMatch(early.output, /lib\//);
  assert.equal(check(session.state.sourceCode.usages.filter(({ file }) => file !== "src/auth.js")).done, true);

  const folder = path.join(path.dirname(project), "team", "projects", "api");
  await writeTaskFolder(folder, project, { ...list, content: list.content.replaceAll("- [ ]", "- [!]") }, { runtime: "node", script: "x", storage: "x" });
  assert.equal((await readAnswers(folder, project, [])).size, 0, "an answer for a path is none for the project");
});

test("a path with unusual characters survives the task list", async (context) => {
  const { session } = await analyzed(context);
  const { state } = scanPath(session.state, "src");
  const name = "a b/--> `x`/ü%.js";
  const [first] = createTaskList(state, undefined, name).content.split("\n");
  assert.equal(decodeURIComponent(/ path=(\S*) -->$/.exec(first)[1]), name);
});
