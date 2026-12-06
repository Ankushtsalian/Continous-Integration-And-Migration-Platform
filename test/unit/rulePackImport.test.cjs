const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { readRuleModule } = require("../../out/codemod/readRuleModule.js");
const { checkEvidence } = require("../../out/codemod/fixEvidence.js");
const { SourceCodeAnalyzer } = require("../../out/codemod/SourceCodeAnalyzer.js");
const { RuleBasedMigrationPlanner } = require("../../out/core/migration-planner/MigrationPlanner.js");
const { renderMigrationPlan } = require("../../out/core/reporting/planReport.js");
const { ImportedPackStore } = require("../../out/rules/imported/ImportedPackStore.js");
const { KnowledgeBase } = require("../../out/rules/imported/KnowledgeBase.js");
const { loadKnowledge, parsePack } = require("../../out/rules/loader/rulePackLoader.js");
const { createPack, createPlanner, createSession, repositoryRoot, rulesPath, temporaryWorkspace } = require("../helpers.cjs");

const compiler = {
  readModule: async (file, text) => readRuleModule(file, text),
  verify: async (rules) => void new SourceCodeAnalyzer(rules),
  checkEvidence: (rule) => checkEvidence(rule),
};
const sourcePack = (id, appliesTo, pattern = {}) => ({
  schemaVersion: 1, kind: "source-rule-pack", technology: "nodejs", id, title: id,
  rules: [{ id: `${id}-rule`, title: "Uses the old client", appliesTo: [appliesTo], guidance: "Use the new client.", patterns: [{ match: { kind: "module", names: ["@acme/old-client"] }, certainty: "possible", ...pattern }] }],
});

async function setup(context, files) {
  const root = await temporaryWorkspace(context, Object.fromEntries(Object.entries(files).map(([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value)])));
  const logs = [];
  const logger = { log: (level, message, fields) => logs.push({ level, message, fields }) };
  const storage = path.join(root, "storage");
  const bundled = await loadKnowledge(rulesPath);
  const create = () => new KnowledgeBase(bundled, new ImportedPackStore(storage, logger), compiler, logger);
  return { root, storage, logs, create, file: (name) => path.join(root, name) };
}

test("JavaScript and TypeScript packs are read as data", () => {
  const expected = { id: "a", list: [1, "x", true, null], text: "one two", nested: { id: "a", extra: "b" } };
  const body = 'id: "a", list: [1, ...rest], text: `one ${word}`, nested: { ...base, ["extra"]: "b" }'.replace('["extra"]', '"extra"');
  const constants = 'const word = "t" + "wo";\nconst rest = ["x", true, null];\nconst base = { id: "a" };\n';
  assert.deepEqual(readRuleModule("a.js", `"use strict";\n${constants}module.exports = { ${body} };`), expected);
  assert.deepEqual(readRuleModule("a.ts", `import type { X } from "y";\ninterface Z { a: string }\n${constants}const pack = { ${body} } as const satisfies Z;\nexport default pack;`), expected);
});

test("anything that would have to run is refused and never runs", () => {
  globalThis.ran = false;
  const cases = [
    ["module.exports = (globalThis.ran = true);", /Line 1 cannot be used/],
    ["const a = {};\nmodule.exports = { b: require('fs') };", /Line 2 cannot be used/],
    ["module.exports = { get a() { globalThis.ran = true; return 1; } };", /cannot be used/],
    ["module.exports = { a: () => 1 };", /never runs them/],
    ["module.exports = { [name]: 1 };", /cannot be used/],
    ["module.exports = { a: process.env.HOME };", /cannot be used/],
    ["let a = 1;\nmodule.exports = { a };", /cannot be used/],
    ["const a = b;\nconst b = a;\nmodule.exports = a;", /cannot be used/],
    ["module.exports = {", /syntax error/],
    ["const a = 1;", /exactly one/],
    ["module.exports = 1;\nmodule.exports = 2;", /exactly one/],
    [`const a0 = ["x"];\n${Array.from({ length: 30 }, (_, i) => `const a${i + 1} = [...a${i}, ...a${i}];`).join("\n")}\nmodule.exports = a30;`, /too large/],
  ];
  for (const [text, reason] of cases) {
    assert.throws(() => readRuleModule("pack.js", text), reason, text.slice(0, 60));
  }
  assert.equal(globalThis.ran, false);
  delete globalThis.ran;
  const value = readRuleModule("a.js", 'module.exports = { "__proto__": { polluted: 1 }, id: "a" };');
  assert.equal(value.polluted, undefined);
  assert.equal({}.polluted, undefined);
});

test("packs are checked together, stored, loaded again and removed in a safe order", async (context) => {
  const { create, file, storage, root } = await setup(context, {
    "detect.json": sourcePack("a-detect", "acme-client"),
    "rules.js": `module.exports = ${JSON.stringify(createPack("z-acme", [{ id: "acme-client", effectiveIn: ["20.0.0"], severity: "breaking", detection: { kind: "source-code", target: "x" } }]))};`,
  });
  const knowledge = create();
  const before = knowledge.registry.rules.length;
  await assert.rejects(knowledge.inspect([file("detect.json")]), /acme-client, which is not a loaded rule/);
  const selection = await knowledge.inspect([file("detect.json"), file("rules.js")]);
  assert.deepEqual(selection.packs.map((pack) => pack.id), ["a-detect", "z-acme"]);
  assert.equal(knowledge.registry.rules.length, before, "an inspection changes nothing");
  assert.equal(fs.existsSync(storage), false);

  await knowledge.install(selection);
  assert.equal(knowledge.registry.rules.length, before + 1);
  fs.rmSync(file("rules.js"));
  const reloaded = create();
  assert.deepEqual(await reloaded.load(), [], "a pack can need another one that is loaded after it");
  assert.equal(reloaded.registry.sourceRulesFor("acme-client").length, 1);

  await assert.rejects(reloaded.remove("z-acme"), /Another imported rule pack needs z-acme/);
  await assert.rejects(reloaded.remove("node-removed-apis"), /is not imported/);
  await reloaded.remove("a-detect");
  await reloaded.remove("z-acme");
  assert.equal(reloaded.registry.rules.length, before);
  assert.deepEqual(fs.readdirSync(storage), []);
  assert.ok(fs.existsSync(path.join(root, "detect.json")), "the original file stays");
});

test("importing a pack again replaces it", async (context) => {
  const { create, file } = await setup(context, {
    "v1.json": createPack("acme", [{ id: "one" }]),
    "v2.json": createPack("acme", [{ id: "one" }, { id: "two" }]),
  });
  const knowledge = create();
  await knowledge.install(await knowledge.inspect([file("v1.json")]));
  const update = await knowledge.inspect([file("v2.json")]);
  assert.deepEqual(update.replaces, ["acme"]);
  await knowledge.install(update);
  assert.deepEqual(knowledge.imported.map(({ pack }) => pack.rules.length), [2]);
  const reloaded = create();
  await reloaded.load();
  assert.equal(reloaded.imported[0].pack.rules.length, 2);
});

test("unusable files are refused with a reason that does not quote them", async (context) => {
  const { create, file } = await setup(context, {
    "broken.json": '{ "token": secret-value }',
    "other.json": { kind: "something" },
    "notes.txt": "x",
    "bundled-id.json": createPack("node-removed-apis", []),
    "bundled-rule.json": createPack("acme", [{ id: "openssl-3" }]),
    "bad-id.json": createPack("acme", [{ id: "a](javascript:x)" }]),
    "template.json": sourcePack("acme", "openssl-3", { match: { kind: "member", module: "util", names: ["x"], use: "call" }, certainty: "certain", fix: { action: { kind: "expression", template: "$1; evil()" }, risk: "low", confidence: "high", availableSince: ["16.0.0"] } }),
    "big.json": " ".repeat(2_000_001),
    "ok.json": createPack("acme", [{ id: "one" }]),
  });
  const knowledge = create();
  const reasons = { "broken.json": /not valid JSON/, "other.json": /rule pack/, "notes.txt": /file types/, "bundled-id.json": /part of CIMP/, "bundled-rule.json": /defined in both/, "bad-id.json": /invalid value for "id"/, "template.json": /unsupported template/, "big.json": /at most 2 MB/, "missing.json": /ENOENT/ };
  for (const [name, reason] of Object.entries(reasons)) {
    await assert.rejects(knowledge.inspect([file(name)]), (error) => {
      assert.equal(error.name, "RulePackError", name);
      assert.match(error.message, reason);
      assert.doesNotMatch(error.message, /secret-value/);
      return true;
    });
  }
  await assert.rejects(knowledge.inspect([file("ok.json"), file("ok.json")]), /selected twice/);
  await assert.rejects(knowledge.inspect([]), /No file/);
  assert.deepEqual(knowledge.imported, []);
});

test("a stored pack that no longer fits is reported and does not stop the others", async (context) => {
  const { create, file, storage, logs } = await setup(context, {
    "a.json": createPack("acme-a", [{ id: "one" }]),
    "b.json": createPack("acme-b", [{ id: "two" }]),
  });
  const knowledge = create();
  await knowledge.install(await knowledge.inspect([file("a.json"), file("b.json")]));
  for (const name of fs.readdirSync(storage)) {
    const stored = path.join(storage, name);
    const text = fs.readFileSync(stored, "utf8");
    if (text.includes("acme-a")) {
      fs.writeFileSync(stored, text.replace('"one"', '"openssl-3"'));
    }
  }
  fs.writeFileSync(path.join(storage, "damaged.json"), "{");
  const reloaded = create();
  const failures = await reloaded.load();
  assert.deepEqual(failures.map((failure) => failure.id), ["acme-a"]);
  assert.match(failures[0].reason, /openssl-3 is defined in both/);
  assert.deepEqual(reloaded.imported.map((pack) => pack.id), ["acme-b"]);
  assert.ok(logs.some((entry) => /damaged/.test(entry.message)));
});

test("imported rules take part in the plan, and selections survive the change of rules", async (context) => {
  const { create, file } = await setup(context, {
    "rules.json": createPack("acme", [{ id: "acme-client", title: "Old client", effectiveIn: ["20.0.0"], severity: "breaking", detection: { kind: "source-code", target: "x" }, references: ["Wiki) page"] }]),
    "detect.json": sourcePack("acme-detect", "acme-client"),
    "app/package.json": { name: "app" },
    "app/.nvmrc": "18.20.0\n",
    "app/index.js": "require('@acme/old-client');\nrequire('util').isArray(x);\n",
  });
  const knowledge = create();
  const { assessor } = await createPlanner();
  const { session } = await createSession();
  await session.analyze(file("app"));
  session.setTarget("24");
  session.setStrategy("sequential");
  session.decide([session.state.codeChanges[0].change.id], "approved");

  await knowledge.install(await knowledge.inspect([file("rules.json"), file("detect.json")]));
  const states = [];
  session.onDidChange((state) => states.push(state));
  session.changeRules(new RuleBasedMigrationPlanner(knowledge.registry, assessor), new SourceCodeAnalyzer(knowledge.registry.sourceRules));
  assert.deepEqual(states, [undefined], "old results are not shown with new rules");
  assert.equal(session.state, undefined);
  const state = await session.analyze(file("app"));
  assert.equal(state.planning.selected, "sequential");
  assert.equal(state.target.version.text, "24");
  assert.equal(state.codeChanges[0].decision, "approved");
  const finding = state.planning.plans.direct.stages[0].findings.find((item) => item.rule.id === "acme-client");
  assert.equal(finding.status, "review");
  assert.equal(finding.evidence[0].file, "index.js");
  assert.match(renderMigrationPlan(state), /Source: Wiki\) page\. `acme-client`/);
});

test("the examples in the rule pack guide are valid, and their fixes pass their evidence", async () => {
  const guide = fs.readFileSync(path.join(repositoryRoot, "RULE-PACKS.md"), "utf8").replaceAll("\r\n", "\n");
  const examples = [...guide.matchAll(/```(json|ts|js)\n([\s\S]*?)```/g)].map(([, language, text]) =>
    parsePack(language === "json" ? JSON.parse(text) : readRuleModule(`example.${language}`, text)),
  );
  assert.deepEqual(examples.map((pack) => pack.id), ["acme-runtime", "acme-runtime-code", "team-crypto-fixes"]);
  const fixes = examples.flatMap((pack) => ("coverage" in pack ? [] : pack.rules)).filter((rule) => rule.patterns.some(({ fix }) => fix));
  assert.equal(fixes.length, 1);
  for (const rule of fixes) {
    const evidence = await checkEvidence(rule);
    assert.deepEqual(evidence.problems, [], rule.id);
    assert.ok(evidence.contextChecks > 0);
  }
});
