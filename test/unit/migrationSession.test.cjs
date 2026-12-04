const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ProjectDiscovery } = require("../../out/core/project-discovery/ProjectDiscovery.js");
const { renderDiscoveryReport } = require("../../out/core/reporting/discoveryReport.js");
const { buildTree } = require("../../out/providers/sidebar/treeModel.js");
const { createSession, fixture, temporaryWorkspace } = require("../helpers.cjs");

function countingDiscoverer() {
  const inner = new ProjectDiscovery();
  const discoverer = {
    calls: 0,
    discover(...args) {
      discoverer.calls += 1;
      return inner.discover(...args);
    },
  };
  return discoverer;
}

test("changing the target or source recalculates without scanning again", async () => {
  const discoverer = countingDiscoverer();
  const { session } = await createSession({ discoverer });
  await session.analyze(fixture("consistent-node14"));
  let changes = 0;
  session.onDidChange(() => (changes += 1));

  assert.equal(session.setTarget("22.15.0").ok, true);
  assert.equal(session.state.target.releaseLinesCrossed.length, 8);
  assert.equal(session.state.target.localRuntimes.length, 1);
  session.setTarget("16");
  assert.deepEqual(session.state.target.releaseLinesCrossed, ["15", "16"]);
  session.setSourceOverride("18");
  assert.equal(session.state.target.direction, "downgrade");

  assert.equal(discoverer.calls, 1);
  assert.equal(changes, 3);
});

test("an override wins over detection and can be removed", async () => {
  const { session } = await createSession();
  await session.analyze(fixture("conflicting-versions"));
  assert.deepEqual(session.state.source, { origin: "none" });

  session.setSourceOverride("14.21.3");
  assert.equal(session.state.source.version.text, "14.21.3");
  assert.equal(session.state.source.origin, "override");
  assert.equal(session.state.detection.status, "conflict", "the conflict stays visible");

  session.clearSourceOverride();
  assert.deepEqual(session.state.source, { origin: "none" });
});

test("invalid input changes nothing", async () => {
  const { session } = await createSession();
  assert.throws(() => session.setTarget("22"), /Analyze a workspace/);
  await session.analyze(fixture("consistent-node14"));
  session.setTarget("22");
  assert.equal(session.setTarget("nonsense").ok, false);
  assert.equal(session.state.target.version.text, "22");
});

test("selections survive a refresh but not a switch to another project", async () => {
  const { session } = await createSession();
  await session.analyze(fixture("consistent-node14"));
  session.setTarget("22");
  session.setSourceOverride("16");
  await session.analyze(fixture("consistent-node14"));
  assert.equal(session.state.target.version.text, "22");
  assert.equal(session.state.source.origin, "override");

  await session.analyze(fixture("monorepo"));
  assert.equal(session.state.target, undefined);
  assert.equal(session.state.source.origin, "detected");
});

test("a newer analysis replaces one that is still running", async () => {
  const { session } = await createSession();
  const first = session.analyze(fixture("consistent-node14"));
  const second = session.analyze(fixture("monorepo"));
  await assert.rejects(first, { name: "AbortError" });
  await second;
  assert.equal(session.state.metadata.projectName, "workspace-root");
});

test("a failed analysis keeps the previous result", async () => {
  const { session } = await createSession();
  await session.analyze(fixture("monorepo"));
  await assert.rejects(session.analyze("relative/path"), { code: "invalid-root" });
  assert.equal(session.state.metadata.projectName, "workspace-root");
});

test("the report and sidebar show evidence, conflicts and no secret or source content", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": JSON.stringify({
      name: "[click](command:evil) <img>",
      scripts: { start: "API_KEY=do-not-leak node --inspect=do-not-leak app.js" },
    }),
    ".nvmrc": "18",
    Dockerfile: "FROM node:20\nENV PASSWORD=do-not-leak",
    ".env": "TOKEN=do-not-leak",
    "src/app.js": "const x = 'do-not-leak';",
  });
  const { session, logs } = await createSession();
  await session.analyze(root);
  session.setTarget("22");

  const report = renderDiscoveryReport(session.state);
  const tree = JSON.stringify(buildTree(session.state));
  for (const output of [report, tree, JSON.stringify(logs), JSON.stringify(session.state)]) {
    assert.doesNotMatch(output, /do-not-leak/);
  }
  assert.match(report, /\.nvmrc:1 declares 18, but Dockerfile:1 declares 20/);
  assert.match(report, /crossed:.+ unknown until the source version is set/);
  assert.match(report, /--inspect/);
  assert.doesNotMatch(report, /[^\\]\[click|[^\\]<img/, "project text must not become Markdown or HTML");
  assert.match(tree, /Source: not determined/);
  assert.match(tree, /Target: Node\.js 22/);
});
