// Validation compares with the state before, and its results decide how far a fix is trusted.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { assessChange, PROVEN, readExperience } = require("../../out/core/confidence/assessChange.js");
const { compareWithBaseline } = require("../../out/core/confidence/compareWithBaseline.js");
const { renderValidationReport } = require("../../out/core/reporting/validationReport.js");
const { parseNodeVersion } = require("../../out/core/version-management/nodeVersionParser.js");
const { createSession, temporaryWorkspace } = require("../helpers.cjs");

const CURRENT = process.versions.node;
const real = { runtimes: [{ version: parseNodeVersion(CURRENT), origin: "PATH", executable: process.execPath }], warnings: [] };

async function open(context, files) {
  const root = await temporaryWorkspace(context, { ".nvmrc": "14.21.3\n", ...files });
  const storage = await temporaryWorkspace(context, {});
  const create = async () => {
    const { session } = await createSession({ storage, runtimeProbe: { probe: async () => real } });
    await session.analyze(root);
    session.setTarget(CURRENT);
    return session;
  };
  return { root, storage, create, session: await create() };
}
async function applyCode(session) {
  const ids = session.state.codeChanges.map(({ change }) => change.id);
  session.decide(ids, "approved", ids);
  return session.applyApproved(ids);
}
const result = (state, id) => state.validation.results.find((item) => item.id === id);

test("a check before the migration shows which failures are new, also after a reload", async (context) => {
  const { session, create, storage } = await open(context, {
    "package.json": JSON.stringify({ scripts: { build: "node -e \"process.exit(1)\"", test: "node test.js" } }),
    "a.js": "module.exports = (x) => require('util').isBoolean(x);\n",
    // Passes only while the old call is there.
    "test.js": "if (!require('fs').readFileSync('a.js', 'utf8').includes('util')) process.exit(1);\n",
  });
  const before = await session.checkBefore(["build", "test"]);
  assert.deepEqual(before.baseline.results.map((item) => [item.id, item.status]), [["build", "failed"], ["test", "passed"]]);
  const run = await applyCode(session);
  assert.equal(run.baseline.results.length, 2);
  await assert.rejects(session.checkBefore(["test"]), /already changed/);

  const later = await create();
  const state = await later.validate(["build", "test"]);
  assert.equal(result(state, "build").comparison, "failed-before");
  assert.equal(result(state, "test").comparison, "new-failure");
  assert.match(renderValidationReport(state), /Failed \(new\)/);
  assert.match(later.state.runs[0].events.at(-1).message, /New failures since the check before the migration: 1/);
  assert.equal(later.state.runs[0].changes[0].outcome, "failed");
  await later.rollback(run.id);
  // Nobody knows better yet, so the same fix now needs a confirmation of its own.
  const [{ change, reasons }] = later.state.codeChanges;
  assert.deepEqual([change.risk, change.confidence], ["high", "low"]);
  assert.match(reasons.join(), /Something failed after this fix in 1 migration/);
  assert.throws(() => later.decide([change.id], "approved"), /high-risk/);
  assert.equal(later.assess({ usages: later.state.sourceCode.usages, changes: later.state.sourceCode.changes }).changes[0].risk, "high");
  assert.equal((await fs.readdir(storage)).length, 1);
});

test("a change counts as verified only if tests that load the file passed with exactly this code", async (context) => {
  const { root, session } = await open(context, {
    "package.json": JSON.stringify({ scripts: { test: "node test.js" } }),
    "tested.js": "module.exports = (x) => require('util').isBoolean(x);\n",
    "untested.js": "module.exports = (x) => require('util').isString(x);\n",
    "edited.js": "module.exports = (x) => require('util').isNumber(x);\n",
    "test.js": "require('./tested'); require('./edited');\n",
  });
  const confidence = Object.fromEntries(session.state.codeChanges.map(({ change }) => [change.file, change.confidence]));
  assert.equal(confidence["untested.js"], "medium");
  assert.equal(confidence["tested.js"], "high");
  await applyCode(session);
  await fs.appendFile(path.join(root, "edited.js"), "// mine\n");
  await session.validate(["test"]);
  const outcomes = Object.fromEntries(session.state.runs[0].changes.map(({ file, outcome }) => [file, outcome]));
  assert.deepEqual(outcomes, { "edited.js": undefined, "tested.js": "verified", "untested.js": undefined });
});

const report = (status, problems, more = {}) => ({
  target: "24", finishedAt: "2026-01-01", results: [{ id: "types", title: "Type check", command: "tsc", status, detail: "", ...(problems ? { problems } : {}) }], ...more,
});
const compare = (now, before) => compareWithBaseline(now, before).results[0];

test("problems are compared without their lines", () => {
  const old = { code: "TS1", file: "a.ts", line: 3 };
  assert.equal(compare(report("failed", [{ ...old, line: 9 }]), report("failed", [old])).comparison, "failed-before");
  const added = compare(report("failed", [old, { code: "TS2", file: "b.ts" }]), report("failed", [old]));
  assert.equal(added.comparison, "new-failure");
  assert.deepEqual(added.problems.map((item) => item.isNew), [undefined, true]);
  assert.equal(compare(report("failed", [old, old]), report("failed", [old])).comparison, "new-failure");
  assert.match(compare(report("failed"), report("failed")).detail, /cannot tell whether the reasons are the same/);
  assert.equal(compare(report("passed"), report("failed")).comparison, "fixed");
  // A list that was cut off proves nothing.
  const many = Array.from({ length: 100 }, (_, index) => ({ code: `TS${index}`, file: "a.ts" }));
  assert.equal(compare(report("failed", [{ code: "TS999" }]), report("failed", many)).comparison, "failed-before");
  assert.equal(compare(report("failed"), report("passed", undefined, { target: "22" })).comparison, undefined, "another target");
});

test("a learned fix needs no separate confirmation once it is proven, and others keep their risk", () => {
  const change = { file: "a.js", fixKey: "learned/x#1", risk: "high", confidence: "medium" };
  const links = { tested: new Set(["a.js"]), importedBy: new Map(), hasTests: true };
  const certain = [{ certainty: "certain" }];
  const runs = (count, key, outcome = "verified", restored = false) =>
    Array.from({ length: count }, () => ({ files: [{ path: "a.js", restored }], changes: [{ file: "a.js", fixKey: key, outcome }] }));
  const risk = (history, item = change, usages = certain, project = links) => assessChange(item, usages, project, readExperience(history)).change.risk;
  assert.equal(risk(runs(PROVEN - 1, "learned/x#1")), "high");
  assert.equal(risk(runs(PROVEN, "learned/x#1")), "medium");
  assert.equal(risk(runs(PROVEN, "learned/x#2")), "high", "another version of the fix");
  assert.equal(risk(runs(PROVEN, "learned/x#1", "verified", true)), "high", "rolled back");
  assert.equal(risk([...runs(PROVEN, "learned/x#1"), ...runs(1, "learned/x#1", "failed")]), "high");
  assert.equal(risk(runs(PROVEN, "learned/x#1"), change, [{ certainty: "possible" }]), "high");
  assert.equal(risk(runs(PROVEN, "learned/x#1"), change, certain, { ...links, tested: new Set() }), "high", "no test would notice");
  assert.equal(risk(runs(PROVEN, "own#1"), { ...change, fixKey: "own#1" }), "high", "a person set this risk");
});
