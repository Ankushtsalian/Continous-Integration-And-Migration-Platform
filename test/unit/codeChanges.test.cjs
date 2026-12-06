// From a project on disk to reviewed code changes: scanning, planning, decisions and previews.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { renderDashboard } = require("../../out/providers/dashboard/dashboardView.js");
const { SourceCodeAnalyzer } = require("../../out/codemod/SourceCodeAnalyzer.js");
const { RuleIndex } = require("../../out/codemod/transformer/ruleIndex.js");
const { ProjectDiscovery } = require("../../out/core/project-discovery/ProjectDiscovery.js");
const { WorkspaceReader } = require("../../out/core/workspace/WorkspaceReader.js");
const { renderDiscoveryReport } = require("../../out/core/reporting/discoveryReport.js");
const { renderMigrationPlan, renderPlanComparison } = require("../../out/core/reporting/planReport.js");
const { buildTree } = require("../../out/providers/sidebar/treeModel.js");
const { parseRulePack } = require("../../out/rules/loader/rulePackParser.js");
const { parseSourceRulePack } = require("../../out/rules/loader/sourceRuleParser.js");
const { RuleRegistry } = require("../../out/rules/registry/RuleRegistry.js");
const { createPack, createPlanner, createSession, fixture, temporaryWorkspace } = require("../helpers.cjs");

const project = (files) => ({ "package.json": JSON.stringify({ name: "app" }), ".nvmrc": "14.21.3", ...files });
const open = async (context, files, overrides) => {
  const root = await temporaryWorkspace(context, project(files));
  const { session, logs } = await createSession(overrides);
  await session.analyze(root);
  return { root, session, logs };
};
const titles = (session) => session.state.codeChanges.map(({ change }) => change.title);
const statusOf = (session, id) => {
  const { planning } = session.state;
  return planning.plans[planning.selected].stages.flatMap((stage) => stage.findings).find((item) => item.rule.id === id)?.status;
};

const sourcePack = (rules) => ({
  schemaVersion: 1,
  kind: "source-rule-pack",
  technology: "nodejs",
  id: "test-source",
  title: "Test",
  rules: rules.map((rule) => ({ id: "rule", title: "Title", appliesTo: ["x"], guidance: "Do it by hand.", patterns: [], ...rule })),
});
const member = { kind: "member", module: "util", names: ["old"], use: "any" };
const fixOf = (action, risk = "low") => ({ action, risk, confidence: "high", availableSince: ["10.0.0"] });

test("changing the target changes the plan's code changes without reading files again", async (context) => {
  const { root, session } = await open(context, { "src/a.js": "const util = require('util');\nutil.isArray(x);\nnew Buffer('x');\n" });
  assert.deepEqual(session.state.codeChanges, [], "no target yet");
  session.setTarget("16");
  assert.deepEqual(titles(session), [], "both were only deprecated before 14 and did not change until 16");
  await fs.rm(path.join(root, "src"), { recursive: true });
  session.setTarget("22");
  assert.deepEqual(titles(session), ["Replace util.isArray()"]);
  session.setSourceOverride("4.0.0");
  assert.deepEqual(titles(session), ["Replace util.isArray()", "Replace the Buffer() constructor"]);
});

test("findings separate used, unused, possible and unknown", async (context) => {
  const { session } = await open(context, {
    "src/a.js": "const crypto = require('crypto');\nconsole.log(crypto.DEFAULT_ENCODING);\nresponse._headers;\n",
  });
  session.setTarget("26");
  assert.equal(statusOf(session, "DEP0091-removed"), "affected");
  assert.equal(statusOf(session, "DEP0066-removed"), "review");
  assert.equal(statusOf(session, "DEP0022-removed"), undefined, "os.tmpDir was removed in 14");
  assert.equal(statusOf(session, "DEP0045-removed"), "not-found");
  assert.equal(statusOf(session, "openssl-3"), "not-checked");
  const [stage] = session.state.planning.plans.direct.stages;
  // Only possible, so it can be changed automatically but has a high risk.
  assert.deepEqual(session.state.codeChanges.map(({ change }) => [change.line, change.risk]), [[3, "high"]]);
  assert.deepEqual(stage.manualCodeTasks.map(({ file, line, api }) => [file, line, api]), [
    ["src/a.js", 2, "crypto.DEFAULT_ENCODING"],
  ]);
});

test("a file that cannot be analyzed is reported and turns 'not found' into 'not checked'", async (context) => {
  const { session } = await open(context, {
    "src/broken.js": "const util = require('util'); util.isArray(;\n",
    "src/flow.js": "// util.isArray\nconst x: string = 1;\n",
    "src/large.js": `// ${"x".repeat(1_100_000)}`,
    "src/fine.js": "const util = require('util');\nutil.isDate(x);\n",
  });
  session.setTarget("24");
  assert.equal(session.state.sourceCode.analyzedFiles, 1);
  assert.deepEqual(session.state.sourceCode.skippedFiles.map((item) => item.file), ["src/broken.js", "src/flow.js", "src/large.js"]);
  assert.equal(statusOf(session, "DEP0045-removed"), "not-checked");
  assert.equal(statusOf(session, "DEP0047-removed"), "affected");
  assert.match(session.state.planning.plans.direct.knowledgeGaps.join(), /could not be analyzed: 3/);
  assert.match(renderDiscoveryReport(session.state), /src\/broken\.js: Line 1 has syntax/);
});

test("source files of every package are read, but not output, dependencies or samples", async (context) => {
  const use = "require('util').isArray(x);\n";
  const { session } = await open(context, {
    "src/a.ts": use,
    "src/types.d.ts": use,
    "src/lib.min.js": use,
    "dist/out.js": use,
    "node_modules/dep/index.js": use,
    "packages/other/package.json": "{}",
    "packages/other/index.js": use,
    "examples/demo/package.json": "{}",
    "examples/demo/index.js": use,
  });
  session.setTarget("24");
  assert.deepEqual(session.state.codeChanges.map(({ change }) => change.file).sort(), ["packages/other/index.js", "src/a.ts"]);
});

test("source files that may hold secrets are never opened, and nothing is called unused because of it", async (context) => {
  const { session } = await open(context, {
    "src/a.js": "",
    "secrets/key.js": "require('util').isArray('do-not-leak');\n",
    "config/credentials.js": "require('util').isArray('do-not-leak');\n",
  });
  session.setTarget("24");
  assert.deepEqual(session.state.codeChanges, []);
  assert.deepEqual(session.state.sourceCode.skippedFiles.map((item) => item.file), ["config/credentials.js", "secrets/key.js"]);
  assert.equal(statusOf(session, "DEP0045-removed"), "not-checked");
  assert.doesNotMatch(JSON.stringify(session.state), /do-not-leak/);
});

test("a file name does not affect parsing, and a failure in one file does not stop the others", async () => {
  const { sourceRules } = (await createPlanner()).registry;
  const texts = {
    "a\\b/Old.JS": "class A extends B { m() { return require('util').isArray(x); } }\n",
    "../odd//name.ts": "export class A extends B { m() { return require('util').isArray(x as any); } }\n",
  };
  const files = { root: "/", readText: async (file) => texts[file] };
  const result = await new SourceCodeAnalyzer(sourceRules).analyze(files, Object.keys(texts));
  assert.deepEqual([result.analyzedFiles, result.changes.length, result.skippedFiles], [2, 2, []]);

  // A rule with a defect stands in for a defect in the parser.
  const [pattern] = sourceRules.find((rule) => rule.id === "util-isArray").patterns;
  const broken = { ...sourceRules[0], id: "broken", patterns: [{ ...pattern, fix: { ...pattern.fix, get action() { throw new TypeError("quotes source"); } } }] };
  const analyzer = new SourceCodeAnalyzer([]);
  Object.assign(analyzer, { index: new RuleIndex([broken]), isRelevant: () => true });
  const failed = await analyzer.analyze(files, Object.keys(texts));
  assert.equal(failed.skippedFiles.length, 2);
  assert.match(failed.skippedFiles[0].reason, /failed on this file \(TypeError\)/);
  assert.doesNotMatch(JSON.stringify(failed), /quotes source/);
});

test("an unchanged file is not analyzed again, and a changed or restored one is", async () => {
  const { sourceRules } = (await createPlanner()).registry;
  const texts = { "a.js": "require('util').isArray(x);\n", "b.js": "require('util').isNull(x);\n", "c.js": "nothing();\n" };
  const files = { root: "/", readText: async (file) => texts[file] };
  const analyzer = new SourceCodeAnalyzer(sourceRules);
  const analyzed = [];
  const { transform } = SourceCodeAnalyzer.prototype;
  analyzer.transform = function (file, ...rest) {
    analyzed.push(file);
    return transform.call(this, file, ...rest);
  };
  const first = await analyzer.analyze(files, Object.keys(texts));
  assert.deepEqual(analyzed.splice(0), ["a.js", "b.js"], "a file without any known name is not parsed");
  assert.deepEqual(await analyzer.analyze(files, Object.keys(texts)), first);
  assert.deepEqual(analyzed.splice(0), []);

  texts["a.js"] = "require('util').isDate(x);\n";
  const second = await analyzer.analyze(files, Object.keys(texts));
  assert.deepEqual(analyzed.splice(0), ["a.js"]);
  assert.deepEqual(second.usages.map((usage) => usage.api), ["util.isDate", "util.isNull"]);
  // An aborted analysis must not replace what is known.
  await assert.rejects(analyzer.analyze(files, Object.keys(texts), AbortSignal.abort()), { name: "AbortError" });
  await analyzer.analyze(files, Object.keys(texts));
  assert.deepEqual(analyzed, []);
});

test("an incomplete scan never calls an API unused", async (context) => {
  const discoverer = new ProjectDiscovery({ maxFiles: 100, maxDepth: 1 });
  const { session } = await open(context, { "a/b/c/deep.js": "require('util').isArray(x);\n" }, { discoverer });
  session.setTarget("24");
  assert.equal(statusOf(session, "DEP0045-removed"), "not-checked");
  assert.match(session.state.planning.plans.direct.knowledgeGaps.join(), /scan was incomplete/);
});

test("decisions are recorded per change, survive target changes and end when the code changes", async (context) => {
  const { root, session } = await open(context, {
    "src/a.js": "const util = require('util');\nutil.isArray(x);\nutil.isNull(x);\n",
    "src/b.js": "require('util').isArray(x);\n",
  });
  session.setTarget("24");
  const ids = session.state.codeChanges.map(({ change }) => change.id);
  const decisions = () => session.state.codeChanges.map((item) => item.decision);
  session.decide([ids[0]], "approved");
  session.decide([ids[1], ids[2]], "rejected");
  assert.deepEqual(decisions(), ["approved", "rejected", "rejected"]);
  session.decide([ids[1]], "pending");
  session.setTarget("22");
  session.setStrategy("sequential");
  assert.deepEqual(decisions(), ["approved", "pending", "rejected"]);

  await fs.appendFile(path.join(root, "src/a.js"), "// edited\n");
  await session.analyze(root);
  assert.deepEqual(decisions(), ["pending", "pending", "rejected"]);
  assert.throws(() => session.decide([ids[0]], "approved"), /not part of the current plan/);
});

test("previews show exactly the selected changes and refuse outdated files", async (context) => {
  const text = "const util = require('util');\r\nutil.isArray(x); // why\r\nutil.isNull(x);\r\n";
  const { root, session } = await open(context, { "src/a.js": text, "src/b.js": "require('util').isArray(x);\n" });
  session.setTarget("24");
  const [first, second, other] = session.state.codeChanges.map(({ change }) => change.id);
  assert.deepEqual(await session.previewChanges([first]), {
    original: text,
    proposed: text.replace("util.isArray(x)", "Array.isArray(x)"),
  });
  assert.equal(
    (await session.previewChanges([first, second])).proposed,
    // Once both uses are replaced, the import goes too.
    "Array.isArray(x); // why\r\nx === null;\r\n",
  );
  await assert.rejects(session.previewChanges([first, other]), /one file/);
  await fs.writeFile(path.join(root, "src/a.js"), "changed");
  await assert.rejects(session.previewChanges([first]), /has changed since the analysis/);
  assert.equal(await fs.readFile(path.join(root, "src/a.js"), "utf8"), "changed");
});

test("a high-risk change needs its own confirmation", async (context) => {
  const packs = [parseRulePack(createPack("a", [{ id: "x", detection: { kind: "source-code", target: "util.old" } }]))];
  const sources = [parseSourceRulePack(sourcePack([{ patterns: [{ match: member, fix: fixOf({ kind: "rename", to: "newer" }, "high") }] }]))];
  const { planner } = await createPlanner(packs, sources);
  const { session } = await open(
    context,
    { "a.js": "require('util').old();\n" },
    { planner, sourceAnalyzer: new SourceCodeAnalyzer(sources[0].rules) },
  );
  session.setTarget("24");
  const [{ change }] = session.state.codeChanges;
  assert.equal(change.risk, "high");
  assert.throws(() => session.decide([change.id], "approved"), /own confirmation/);
  assert.equal(session.state.codeChanges[0].decision, "pending");
  session.decide([change.id], "approved", [change.id]);
  assert.equal(session.state.codeChanges[0].decision, "approved");
});

test("a replacement is offered only from the stage that has it, and says when it works already", async (context) => {
  const packs = [parseRulePack(createPack("a", [{ id: "x", effectiveIn: ["15.0.0"], detection: { kind: "source-code", target: "old" } }, { id: "y", effectiveIn: ["19.0.0"], detection: { kind: "source-code", target: "old" } }]))];
  const fix = { ...fixOf({ kind: "rename", to: "newer" }), availableSince: ["20.0.0"] };
  const sources = [parseSourceRulePack(sourcePack([{ appliesTo: ["x", "y"], patterns: [{ match: member, fix }] }]))];
  const { planner } = await createPlanner(packs, sources);
  const { session } = await open(context, { "a.js": "require('util').old();\n" }, { planner, sourceAnalyzer: new SourceCodeAnalyzer(sources[0].rules) });
  session.setTarget("18");
  assert.deepEqual(session.state.codeChanges, []);
  session.setTarget("22");
  session.setStrategy("sequential");
  const { stages } = session.state.planning.plans.sequential;
  // Node.js 18 needs no fix, so the plan does not stop there.
  assert.deepEqual(stages.map((stage) => [stage.to.text, stage.codeChanges.length]), [["16", 0], ["20", 1], ["22", 0]]);
  assert.equal(session.state.codeChanges[0].worksOnSource, false);
  assert.equal(session.state.codeChanges[0].waitsForStage, 2);
});

test("a change for a later stage can be applied now if the next stop has the replacement", async (context) => {
  // "w" makes the plan stop at 18; 20 needs no fix, so the next stop is 22.
  const packs = [
    parseRulePack(
      createPack("a", [
        { id: "w", effectiveIn: ["18.0.0"], detection: { kind: "source-code", target: "old" } },
        { id: "x", effectiveIn: ["22.0.0"], detection: { kind: "source-code", target: "old" } },
      ]),
    ),
  ];
  const open16 = async (availableSince) => {
    const fix = { ...fixOf({ kind: "rename", to: "newer" }, "high"), availableSince };
    const sources = [parseSourceRulePack(sourcePack([{ appliesTo: ["w", "x"], patterns: [{ match: member, fix }] }]))];
    const { planner } = await createPlanner(packs, sources);
    const { session } = await open(context, { "a.js": "require('util').old();\n" }, { planner, sourceAnalyzer: new SourceCodeAnalyzer(sources[0].rules) });
    session.setTarget("24");
    session.setStrategy("sequential");
    return session;
  };
  const apply = async (session) => {
    const [{ change }] = session.state.codeChanges;
    session.decide([change.id], "approved", [change.id]);
    return session.applyApproved([change.id]);
  };
  const now = await open16(["15.0.0"]);
  const [item] = now.state.codeChanges;
  assert.deepEqual([item.worksOnSource, item.waitsForStage], [false, undefined]);
  assert.equal((await apply(now)).status, "applied");

  const later = await open16(["19.0.0"]);
  assert.deepEqual(later.state.planning.plans.sequential.stages.map(({ to }) => to.text), ["18", "22", "24"]);
  assert.equal(later.state.codeChanges[0].waitsForStage, 2);
  await assert.rejects(apply(later), /not part of the current stage/);
  const page = renderDashboard({ state: later.state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true } });
  // Only the fixes of the current step are shown; the change of the next one is not offered yet.
  assert.match(page.findings, /step 1 of 3: Node\.js 14\.21\.3 to 18/);
  assert.doesNotMatch(page.changes, /a\.js/);
  later.setStrategy("direct");
  assert.equal(later.state.codeChanges[0].waitsForStage, undefined);
  assert.equal((await apply(later)).status, "applied");
});

test("a sequential step that is fixed asks to continue with the next version that needs a fix", async (context) => {
  // "w" needs a fix at 18 and "x" at 22. Node.js 16 and 20 need none, so the plan does not stop there.
  const packs = [
    parseRulePack(
      createPack("a", [
        { id: "w", effectiveIn: ["18.0.0"], detection: { kind: "source-code", target: "old" } },
        { id: "x", effectiveIn: ["22.0.0"], detection: { kind: "source-code", target: "older" } },
        // CIMP has no check for "v": Claude may search for it, but that does not hold the step.
        { id: "v", effectiveIn: ["18.0.0"], detection: { kind: "source-code", target: "maybe" } },
      ]),
    ),
  ];
  const sources = [
    parseSourceRulePack(
      sourcePack([
        { id: "fix-w", appliesTo: ["w"], patterns: [{ match: member, fix: { ...fixOf({ kind: "rename", to: "newer" }), availableSince: ["15.0.0"] } }] },
        { id: "fix-x", appliesTo: ["x"], patterns: [{ match: { ...member, names: ["older"] }, fix: { ...fixOf({ kind: "rename", to: "newest" }), availableSince: ["21.0.0"] } }] },
      ]),
    ),
  ];
  const { planner } = await createPlanner(packs, sources);
  const { session } = await open(context, { "a.js": "require('util').old();\nrequire('util').older();\n" }, { planner, sourceAnalyzer: new SourceCodeAnalyzer(sources[0].rules) });
  session.setTarget("24");
  session.setStrategy("sequential");
  const stops = () => session.state.planning.plans.sequential.stages.map(({ to }) => to.text);
  const page = () => renderDashboard({ state: session.state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true } }).findings;
  assert.deepEqual(stops(), ["18", "22", "24"]);
  assert.doesNotMatch(page(), /Step 1 is done/, "nothing is fixed yet");
  assert.doesNotMatch(page(), /finding-x/, "the fix of the next step is not shown yet");

  // As Auto-fix does: the code and the version file of this step.
  const ids = [...session.state.codeChanges, ...session.state.configurationChanges].filter((item) => item.waitsForStage === undefined).map(({ change }) => change.id);
  session.decide(ids, "approved", ids);
  assert.equal((await session.applyApproved(ids)).status, "applied");
  assert.deepEqual(stops(), ["18", "22", "24"], "the step stays until the person continues");
  assert.match(page(), /Step 1 is done/);
  assert.ok(page().includes("Continue: Node.js 18 to 22"));
  assert.match(page(), /data-action="clearSource"/, ".nvmrc names 18 now, so continuing uses it");
  assert.match(page(), /Claude can still check 1 change/, "the search for v is offered, not required");
  const changes = renderDashboard({ state: session.state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true } }).changes;
  assert.ok(!changes.includes("Continue: Node.js 18 to 22"), "the list above, in the same tab, offers the next step once");

  session.clearSourceOverride();
  assert.deepEqual(stops(), ["22", "24"], "the next step starts at the version that needs a fix");
  assert.match(page(), /finding-x/);
});

test("a sequential step that Claude fixed stays until the person continues", async (context) => {
  // Both need a fix by hand: "w" at 18, "x" at 22.
  const packs = [
    parseRulePack(
      createPack("a", [
        { id: "w", effectiveIn: ["18.0.0"], detection: { kind: "source-code", target: "old" } },
        { id: "x", effectiveIn: ["22.0.0"], detection: { kind: "source-code", target: "older" } },
      ]),
    ),
  ];
  const sources = [
    parseSourceRulePack(
      sourcePack([
        { id: "find-w", appliesTo: ["w"], patterns: [{ match: member }] },
        { id: "find-x", appliesTo: ["x"], patterns: [{ match: { ...member, names: ["older"] } }] },
      ]),
    ),
  ];
  const { planner } = await createPlanner(packs, sources);
  const { root, session } = await open(context, { "a.js": "require('util').old();\nrequire('util').older();\n" }, { planner, sourceAnalyzer: new SourceCodeAnalyzer(sources[0].rules) });
  session.setTarget("24");
  session.setStrategy("sequential");
  const stops = () => session.state.planning.plans.sequential.stages.map(({ to }) => to.text);
  const page = () => renderDashboard({ state: session.state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true } });
  assert.deepEqual(stops(), ["18", "22", "24"]);

  // As Claude does: it fixes the code of this step and leaves the version file to Auto-fix.
  await session.startHandover();
  await fs.writeFile(path.join(root, "a.js"), "require('util').newer();\nrequire('util').older();\n");
  await session.finishHandover();
  assert.deepEqual(stops(), ["18", "22", "24"], "nothing is left to fix at 18, but the project is not there yet");
  assert.deepEqual(session.state.configurationChanges.map(({ change }) => change.title), ["Change Node.js 14.21.3 to 18"]);
  assert.doesNotMatch(page().findings, /Step 1 is done/, "the version file still names 14");
  assert.ok(!page().findings.includes("Continue: Node.js 18 to 22"), "Auto-fix can still change the version file, so that comes first");
  assert.ok(!page().findings.includes("Switch to the direct plan"), "the way on comes with Continue, once the step is done");
  assert.match(page().findings, /Auto-fix this step \(1\)/);
  assert.doesNotMatch(page().findings, /Apply 1 approved change|Preview approved changes/, "nothing is approved yet");

  const ids = session.state.configurationChanges.map(({ change }) => change.id);
  session.decide(ids, "approved", ids);
  // Apply now does what Auto-fix would do, so only Apply is offered.
  assert.doesNotMatch(page().findings, /Auto-fix this step/);
  assert.match(page().findings, /Preview approved changes of this step/);
  assert.match(page().findings, /Apply 1 approved change of this step/);
  assert.equal((await session.applyApproved(ids)).status, "applied");
  assert.deepEqual(stops(), ["18", "22", "24"]);
  assert.match(page().findings, /Step 1 is done/);
  assert.ok(page().findings.includes("Continue: Node.js 18 to 22"));
  assert.ok(!page().changes.includes("Continue: Node.js 18 to 22"), "offered once, in the list above");
  session.clearSourceOverride();
  assert.deepEqual(stops(), ["22", "24"]);
});

test("a sequential step with only entries to review left still offers the next step", async (context) => {
  // "r" can only be reviewed at 18; "x" needs a fix by hand at 22.
  const packs = [
    parseRulePack(
      createPack("a", [
        { id: "r", effectiveIn: ["18.0.0"], detection: { kind: "manual", target: "Check the servers" } },
        { id: "x", effectiveIn: ["22.0.0"], detection: { kind: "source-code", target: "older" } },
      ]),
    ),
  ];
  const sources = [parseSourceRulePack(sourcePack([{ id: "find-x", appliesTo: ["x"], patterns: [{ match: { ...member, names: ["older"] } }] }]))];
  const { planner } = await createPlanner(packs, sources);
  // Its own team folder, because Claude's DONE is written into it below.
  const team = await temporaryWorkspace(context, {});
  const { root, session } = await open(
    context,
    { "a.js": "require('util').older();\n" },
    { planner, sourceAnalyzer: new SourceCodeAnalyzer(sources[0].rules), handoverFolder: () => path.join(team, "project") },
  );
  session.setTarget("24");
  session.setStrategy("sequential");
  const stops = () => session.state.planning.plans.sequential.stages.map(({ to }) => to.text);
  const page = () => renderDashboard({ state: session.state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true } }).findings;
  assert.deepEqual(stops(), ["18", "22", "24"]);
  assert.equal(statusOf(session, "r"), "review");
  assert.match(page(), /What needs your review\. You start it in Claude Code/, "the Claude button names only what its list holds");
  assert.doesNotMatch(page(), /Everything marked By hand/);

  // Auto-fix changes the version file; then only "Mark 1 as reviewed" is left.
  const ids = [...session.state.codeChanges, ...session.state.configurationChanges].filter((item) => item.waitsForStage === undefined).map(({ change }) => change.id);
  session.decide(ids, "approved", ids);
  assert.equal((await session.applyApproved(ids)).status, "applied");
  assert.match(page(), /Mark 1 as reviewed/);
  assert.match(page(), /Step 1 is done/);
  assert.match(page(), /1 entry still waits for your review/);
  assert.ok(page().includes("Continue: Node.js 18 to 22"));

  // While Claude works the step waits. Its check printing DONE ends the handover by itself: nobody has to end it.
  await session.startHandover();
  assert.ok(!page().includes("Continue: Node.js 18 to 22"));
  assert.match(page(), /Claude is working on this step/);
  assert.doesNotMatch(page(), /End handover/);
  const folder = session.state.handoverFolder;
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, "tasks.md"), "# Node.js 14.21.3 to 18: 1 task\n\n- [x] T1 `r` (checked)\n");
  await fs.writeFile(path.join(folder, "tasks.done.json"), JSON.stringify({ files: {} }));
  await session.analyze(root);
  assert.equal(session.state.runs.some(({ status }) => status === "open"), false, "DONE ended the handover");
  assert.ok(page().includes("Continue: Node.js 18 to 22"));
});

test("invalid source rules are rejected with the rule that is wrong", () => {
  const reject = (pattern, message) =>
    assert.throws(() => parseSourceRulePack(sourcePack([{ id: "bad-rule", patterns: [pattern] }])), (error) => {
      assert.match(error.message, /bad-rule/);
      assert.match(error.message, message);
      return true;
    });
  reject({ match: { kind: "regex" } }, /unsupported kind/);
  reject({ match: { ...member, names: ["a b"] } }, /invalid name/);
  reject({ match: { ...member, when: { minArguments: 1 } } }, /needs "invoke", "call" or "assign"/);
  reject({ match: { ...member, use: "assign", when: { argument: 0, kinds: ["string"] } } }, /only have kinds and values/);
  reject({ match: { ...member, use: "assign" }, fix: fixOf({ kind: "rename", to: "y" }) }, /does not fit/);
  reject({ match: { ...member, use: "call", when: { argumnet: 1 } } }, /unknown key "argumnet"/);
  reject({ match: { ...member, use: "call", when: { kinds: ["string"] } } }, /which argument/);
  reject({ match: member, fix: fixOf({ kind: "eval", code: "x" }) }, /unsupported kind/);
  reject({ match: member, fix: fixOf({ kind: "call", to: "x();y", minArguments: 1, maxArguments: 1 }) }, /invalid name/);
  reject({ match: member, fix: fixOf({ kind: "module", to: "x" }) }, /does not fit/);
  reject({ match: { kind: "property", names: ["x"] }, fix: fixOf({ kind: "rename", to: "y" }) }, /must be high risk/);
  reject({ match: member, fix: fixOf({ kind: "getter", to: "y" }) }, /does not fit/);
  reject({ match: member, fix: fixOf({ kind: "arguments" }) }, /changes nothing/);
  reject({ match: member, fix: fixOf({ kind: "arguments", insert: { argument: 1, value: "run()" } }) }, /not a literal/);
  reject({ match: member, fix: fixOf({ kind: "arguments", wrap: { argument: 1, template: "eval($1); $1" } }) }, /unsupported template/);
  reject({ match: member, fix: fixOf({ kind: "absence", to: "a === b || run()" }) }, /comparison/);
  const create = (rules) => () => new RuleRegistry([parseRulePack(createPack("a", [{ id: "x" }]))], [parseSourceRulePack(sourcePack(rules))]);
  assert.throws(create([{ patterns: [{ match: member }], appliesTo: ["y"] }]), /refers to y/);
  assert.throws(create([{ patterns: [{ match: member }] }, { patterns: [{ match: member }] }]), /defined twice/);
  const unsafe = sourcePack([{ patterns: [{ match: member, fix: fixOf({ kind: "expression", template: "$1; run()" }) }] }]);
  assert.throws(() => new SourceCodeAnalyzer(parseSourceRulePack(unsafe).rules), /unsupported template/);
});

test("analysis can be cancelled", async () => {
  const files = await WorkspaceReader.open(fixture("consistent-node14"));
  await assert.rejects(new SourceCodeAnalyzer([]).analyze(files, ["src/index.js"], AbortSignal.abort()), { name: "AbortError" });
});

test("reports, sidebar and log name places and APIs but never quote source code", async (context) => {
  const { session, logs } = await open(context, {
    "src/a.js": "const util = require('util');\nutil.isArray('do-not-leak');\nnew Buffer(doNotLeak(), 'do-not-leak', ...doNotLeak);\nnew Buffer('do-not-leak');\n",
  });
  session.setSourceOverride("4.0.0");
  session.setTarget("24");
  const report = renderMigrationPlan(session.state);
  assert.match(report, /### Automatic code changes \(2\)/);
  assert.match(report, /src\/a\.js:2/);
  assert.match(report, /### Code to change by hand \(1\)/);
  const tree = JSON.stringify(buildTree(session.state));
  assert.match(tree, /2 to review, 0 approved, 0 rejected/);
  for (const output of [report, renderPlanComparison(session.state), renderDiscoveryReport(session.state), tree, JSON.stringify(logs)]) {
    assert.doesNotMatch(output, /do-?not-?leak/i);
  }
  assert.doesNotMatch(JSON.stringify(session.state), /do-?not-?leak/i);
});
