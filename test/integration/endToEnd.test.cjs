// Migrates whole projects with the real engine and real Node.js, and compares every file.
// To accept intended changes: CIMP_UPDATE_FIXTURES=1 node --test test/integration/endToEnd.test.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { applicableChanges, reviewedChanges } = require("../../out/models/migration.js");
const { parseNodeVersion } = require("../../out/core/version-management/nodeVersionParser.js");
const { createSession, fixture, temporaryWorkspace } = require("../helpers.cjs");

const CURRENT = process.versions.node;
const runtime = {
  runtimes: [{ version: parseNodeVersion(CURRENT), origin: "PATH", executable: process.execPath }],
  warnings: [],
};

/** Every file of a project with its content. */
function read(root) {
  return Object.fromEntries(
    fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort()
      .map((file) => [path.relative(root, file).replaceAll("\\", "/"), fs.readFileSync(file, "utf8")]),
  );
}

async function open(context, name) {
  const root = await temporaryWorkspace(context, {});
  fs.cpSync(path.join(fixture("end-to-end"), name, "before"), root, { recursive: true });
  const { session } = await createSession({
    storage: await temporaryWorkspace(context, {}),
    runtimeProbe: { probe: async () => runtime },
  });
  await session.analyze(root);
  return { root, session, before: read(root) };
}

async function runTests(session) {
  const state = await session.validate(["test"]);
  return state.validation.results.find((item) => item.title === "Tests").status;
}

async function applyEverything(session) {
  session.decide(reviewedChanges(session.state).map((item) => item.change.id), "approved");
  const ids = applicableChanges(session.state).map((item) => item.change.id);
  assert.ok(ids.length > 0, "there is something to apply");
  return session.applyApproved(ids);
}

function compare(root, name) {
  const expected = path.join(fixture("end-to-end"), name, "after");
  if (process.env.CIMP_UPDATE_FIXTURES) {
    fs.rmSync(expected, { recursive: true, force: true });
    fs.cpSync(root, expected, { recursive: true });
  }
  assert.deepEqual(read(root), read(expected));
}

const skip = Number(CURRENT.split(".")[0]) === 24 ? false : `needs Node.js 24 and runs on ${CURRENT}`;

for (const [name, source] of [["commonjs-service", "14.21.3"], ["esm-typescript", "18.20.4"]]) {
  test(`${name}: from ${source} to 24 directly, and back`, { skip }, async (context) => {
    const { root, session, before } = await open(context, name);
    assert.equal(session.state.source.version.text, source);
    session.setTarget("24");
    assert.equal(await runTests(session), "failed", "the project does not work on Node.js 24 yet");

    const run = await applyEverything(session);
    compare(root, name);
    assert.deepEqual(reviewedChanges(session.state), [], "a second migration finds nothing to do");
    assert.equal(await runTests(session), "passed", "the migrated project works on Node.js 24");
    assert.match(session.state.runs[0].events.at(-1).message, /Validated for Node\.js 24: /);

    await session.rollback(run.id);
    assert.deepEqual(read(root), before);
    await session.deleteRun(run.id);
    assert.deepEqual(session.state.runs, []);
    assert.deepEqual(read(root), before, "deleting the history does not touch the project");
  });
}

test("staged-service: from 16 to 24 in stages, and back in the opposite order", { skip }, async (context) => {
  const { root, session, before } = await open(context, "staged-service");
  session.setTarget("24");
  session.setStrategy("sequential");
  assert.equal(await runTests(session), "not-available", "the first stage is Node.js 18, which is not installed here");

  const states = [];
  const runs = [];
  // Node.js 20 and 22 need no fix in this project, so the plan goes from 18 straight to 24.
  for (const stage of ["18", "24"]) {
    assert.equal(session.state.planning.plans.sequential.stages[0].to.text, stage);
    states.push(read(root));
    runs.push(await applyEverything(session));
    assert.equal(runs.at(-1).target, stage);
    assert.match(read(root)[".nvmrc"], new RegExp(`^v?${stage}\\b`));
    // The plan keeps its start until the developer continues with the next stage.
    assert.equal(session.state.source.origin, "migration");
    if (stage !== "24") {
      session.clearSourceOverride();
    }
  }
  compare(root, "staged-service");
  assert.equal(await runTests(session), "passed");

  for (const run of runs.reverse()) {
    await session.rollback(run.id);
    assert.deepEqual(read(root), states.pop());
  }
  assert.deepEqual(read(root), before);
});
