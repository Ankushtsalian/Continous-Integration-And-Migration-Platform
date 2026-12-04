const assert = require("node:assert/strict");
const { before, test } = require("node:test");
const { renderMigrationPlan, renderPlanComparison } = require("../../out/core/reporting/planReport.js");
const { parseNodeVersion } = require("../../out/core/version-management/nodeVersionParser.js");
const { parseRulePack } = require("../../out/rules/loader/rulePackParser.js");
const { buildTree } = require("../../out/providers/sidebar/treeModel.js");
const { createPack, createPlanner, createSession, fixture, runtimes, temporaryWorkspace } = require("../helpers.cjs");

const AREAS = ["runtime", "configuration", "dependencies"];
let tools;
let analysis;
before(async () => {
  tools = await createPlanner();
  const { session } = await createSession();
  analysis = await session.analyze(fixture("consistent-node14"));
});

const request = (source, target, changes = {}) => ({
  source: source && parseNodeVersion(source),
  target: target && parseNodeVersion(target),
  strategy: "direct",
  scope: AREAS,
  metadata: analysis.metadata,
  evidence: analysis.detection.evidence,
  localRuntimes: runtimes("22.15.0"),
  sourceCode: analysis.sourceCode,
  ...changes,
});
const plan = (...args) => tools.planner.plan(request(...args));
const ruleIds = (migrationPlan) =>
  new Set(migrationPlan.stages.flatMap((stage) => stage.findings.map((finding) => finding.rule.id)));

test("a direct plan is one stage that covers every release line in between", () => {
  const { direct } = plan("14.21.3", "22.15.0").plans;
  assert.equal(direct.stages.length, 1);
  const [stage] = direct.stages;
  assert.deepEqual(stage.releaseLines, ["15", "16", "17", "18", "19", "20", "21", "22"]);
  assert.deepEqual(
    stage.components.map((item) => [item.name, item.from, item.to]),
    [
      ["V8", "8.4", "12.4"],
      ["OpenSSL", "1.1", "3.0"],
      ["Native addon ABI", "83", "127"],
      ["Bundled npm", "6", "10"],
    ],
  );
  assert.equal(direct.risk, "high");
  assert.deepEqual(direct.assumptions, []);
});

test("evidence in the project decides the status of each finding", () => {
  const [stage] = plan("14.21.3", "22.15.0").plans.direct.stages;
  const status = new Map(stage.findings.map((finding) => [finding.rule.id, finding.status]));
  assert.equal(status.get("webpack-md4"), "affected");
  assert.equal(status.get("native-abi-127"), "affected");
  assert.equal(status.get("glibc-2-28"), "review");
  assert.equal(status.get("openssl-3"), "not-checked");
  assert.equal(status.get("specifier-resolution-removed"), "not-found");
});

test("a sequential plan stops at each LTS line", () => {
  const path = (source, target) => plan(source, target).comparison.sequentialPath;
  assert.deepEqual(path("14.21.3", "22.15.0"), ["14.21.3", "16", "18", "20", "22.15.0"]);
  assert.deepEqual(path("15.0.0", "19"), ["15.0.0", "16", "18", "19"]);
  assert.deepEqual(path("20.1.0", "25"), ["20.1.0", "22", "24", "25"]);
  assert.deepEqual(path("0.12", "6"), ["0.12", "4", "6"]);
  assert.deepEqual(path("22.1.0", "22.15.0"), ["22.1.0", "22.15.0"]);
});

test("for every pair of major versions, sequential covers everything that direct does", () => {
  const lines = tools.assessor.catalog.lines.filter((line) => line.releases.length > 0 && !line.id.startsWith("0."));
  let pairs = 0;
  lines.forEach((source, index) => {
    for (const target of lines.slice(index + 1)) {
      const { direct, sequential } = plan(source.id, target.id).plans;
      const sequentialIds = ruleIds(sequential);
      const missing = [...ruleIds(direct)].filter((id) => !sequentialIds.has(id));
      assert.deepEqual(missing, [], `${source.id} -> ${target.id}`);
      assert.equal(sequential.stages[0].comparedFrom, direct.stages[0].comparedFrom);
      assert.equal(sequential.stages.at(-1).comparedTo, direct.stages[0].comparedTo);
      pairs += 1;
    }
  });
  assert.equal(pairs, 253);
});

test("imprecise versions are compared conservatively and the plan says so", () => {
  const { direct } = plan("14", "22").plans;
  assert.equal(direct.stages[0].comparedFrom, "14.0.0");
  assert.equal(direct.stages[0].comparedTo, "22.23.5");
  assert.equal(direct.assumptions.length, 2);
  const exact = ruleIds(plan("14.21.3", "22").plans.direct);
  const broad = ruleIds(direct);
  assert.ok([...exact].every((id) => broad.has(id)));
});

test("explains why there is no plan", () => {
  for (const [source, target, reason] of [
    ["14", undefined, /Select a target/],
    [undefined, "22", /Set the source/],
    ["22", "22", /are the same/],
    ["22", "18", /plans upgrades only/],
  ]) {
    const result = plan(source, target);
    assert.equal(result.status, "unavailable");
    assert.match(result.reason, reason);
    assert.match(renderMigrationPlan({ planning: result, codeChanges: [], configurationChanges: [] }), reason);
  }
});

test("missing knowledge is stated", () => {
  const gaps = (source, target) => plan(source, target).plans.direct.knowledgeGaps.join("\n");
  assert.doesNotMatch(gaps("10", "26"), /no runtime behavior knowledge/, "several packs cover the area together");
  assert.match(gaps("26", "27"), /27 had no stable release/);
  assert.match(gaps("24", "40"), /lines after 27 are not in the bundled catalog/);
  assert.match(gaps("22.1.0", "22.99.0"), /newer than the last release CIMP knows/);
  assert.match(gaps("7", "14"), /no runtime behavior knowledge for Node\.js 8, 9\./);
  assert.match(gaps("16", "18"), /runtime behavior is partial/);
});

test("scope limits the plan and is reported", () => {
  const { direct } = plan("14.21.3", "22.15.0", { scope: ["configuration"] }).plans;
  const [stage] = direct.stages;
  assert.ok(stage.findings.every((finding) => finding.area === "configuration"));
  assert.equal(stage.dependencies, undefined);
  assert.equal(stage.configurationChanges.length, 5);
  assert.match(direct.knowledgeGaps.join(), /Left out by your scope selection: runtime, dependencies/);
});

test("configuration changes keep each file's precision and leave ranges to the developer", () => {
  const changes = plan("14.21.3", "22.15.0").plans.direct.stages[0].configurationChanges;
  assert.deepEqual(
    changes.map((change) => [change.file, change.current, change.proposed]),
    [
      [".github/workflows/ci.yml", "14", "22"],
      [".nvmrc", "14.21.3", "22.15.0"],
      ["Dockerfile", "14", "22"],
      ["package.json", ">=14.17 <15", undefined],
      ["package.json", "^14.18.0", "^22.0.0"],
    ],
  );
});

test("configuration of every package is updated, and values that already allow the target are left alone", async () => {
  const { session } = await createSession();
  await session.analyze(fixture("monorepo"));
  session.setTarget("22");
  const changes = session.state.planning.plans.direct.stages[0].configurationChanges;
  assert.deepEqual(changes.map((change) => change.file), [
    "docker/Dockerfile",
    "package.json",
    "packages/legacy/Dockerfile",
    "packages/legacy/package.json",
  ]);
  // The plan starts at Node.js 20, so it must say that a package is older.
  assert.match(session.state.planning.plans.direct.knowledgeGaps.join(), /older than 20\.11\.1.*packages\/legacy\/Dockerfile/);

  await session.analyze(fixture("range-only"));
  session.setSourceOverride("18");
  session.setTarget("22");
  const files = session.state.planning.plans.direct.stages[0].configurationChanges.map((change) => change.file);
  assert.ok(!files.includes("package.json"), "engines already allows 22");
});

test("validation requirements reflect what is available", () => {
  const { sequential } = plan("14.21.3", "22.15.0").plans;
  const availability = (stage, title) => stage.validation.find((item) => item.title === title)?.availability;
  assert.equal(availability(sequential.stages[0], "Target runtime"), "not-available");
  assert.equal(availability(sequential.stages.at(-1), "Target runtime"), "available");
  assert.equal(availability(sequential.stages[0], "Type check"), "available");
  assert.equal(availability(sequential.stages[0], "Lint"), undefined);
});

test("conflicting rules reach the plan", async () => {
  const { planner } = await createPlanner([
    parseRulePack(createPack("a", [{ id: "one", conflictsWith: ["two"] }, { id: "two" }])),
  ]);
  const { direct } = planner.plan(request("16", "18")).plans;
  assert.equal(direct.stages[0].ruleConflicts.length, 1);
  assert.match(direct.risks.join(), /conflicting advice: 1/);
});

test("the comparison describes both strategies without choosing one", () => {
  const { comparison, plans } = plan("14.21.3", "22.15.0");
  assert.equal(comparison.sequentialStages, 4);
  assert.ok(comparison.onlyInSequential.includes("native-abi-108"));
  assert.ok(comparison.onlyInSequential.every((id) => !ruleIds(plans.direct).has(id)));
  const same = plan("22", "23").comparison;
  assert.match(same.observations.join(), /both strategies are the same/);
});

test("changing strategy and scope recalculates without a new scan and resets with the project", async () => {
  const { session } = await createSession();
  await session.analyze(fixture("consistent-node14"));
  const { metadata } = session.state;
  session.setTarget("22");
  session.setStrategy("sequential");
  session.setScope(["runtime"]);
  assert.equal(session.state.metadata, metadata);
  assert.equal(session.state.planning.selected, "sequential");
  assert.deepEqual(session.state.planning.plans.sequential.scope, ["runtime"]);
  assert.throws(() => session.setScope([]), /at least one area/);

  await session.analyze(fixture("monorepo"));
  session.setTarget("22");
  assert.equal(session.state.planning.selected, "direct");
  assert.deepEqual(session.state.planning.plans.direct.scope, AREAS);
});

test("reports and sidebar show findings, unchecked work and no project content", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": JSON.stringify({
      name: "x",
      scripts: { start: "KEY=do-not-leak node --trace-atomics-wait --title=do-not-leak app.js" },
      dependencies: { "bad|<img>": "1" },
    }),
    "package-lock.json": JSON.stringify({
      lockfileVersion: 3,
      packages: { "node_modules/bad|<img>": { version: "1.0.0", engines: { node: "<20" } } },
    }),
    ".nvmrc": "18.20.0",
    "src/app.js": "'do-not-leak'",
  });
  const { session } = await createSession();
  await session.analyze(root);
  session.setTarget("24");
  for (const strategy of ["direct", "sequential"]) {
    session.setStrategy(strategy);
    const report = renderMigrationPlan(session.state);
    const tree = JSON.stringify(buildTree(session.state));
    for (const output of [report, tree, renderPlanComparison(session.state)]) {
      assert.doesNotMatch(output, /do-not-leak/);
    }
    assert.match(report, /--trace-atomics-wait in package\.json \(scripts\.start\)/);
    assert.match(report, /### Not checked/);
    assert.match(report, /bad\\\|\\<img\\>/);
    assert.match(tree, new RegExp(`Plan: ${strategy}`));
  }
});
