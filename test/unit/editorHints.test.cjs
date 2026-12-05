const assert = require("node:assert/strict");
const { test } = require("node:test");
const { applyChanges } = require("../../out/codemod/generator/textEdits.js");
const { SourceCodeAnalyzer } = require("../../out/codemod/SourceCodeAnalyzer.js");
const { createHints } = require("../../out/core/live-analysis/editorHints.js");
const { createPlanner, createSession, temporaryWorkspace } = require("../helpers.cjs");

test("unsaved text is checked against the plan, with one hint for each place", async (context) => {
  const root = await temporaryWorkspace(context, { "package.json": "{}", ".nvmrc": "14.21.3", "a.js": "" });
  const { registry } = await createPlanner();
  const analyzer = new SourceCodeAnalyzer(registry.sourceRules);
  const { session } = await createSession();
  await session.analyze(root);
  const hints = async (text, target, strategy = "direct") => {
    session.setTarget(target);
    const analysis = await analyzer.analyzeText("a.js", text);
    return createHints(analysis, session.state.planning.plans[strategy], (id) => registry.sourceRulesFor(id));
  };

  const text = "const util = require('util');\nconst url = require('url');\nutil.isBoolean(x);\nurl.parse(a).port;\ncrypto.createCipher('a');\nrequire('crypto').createCipher('a', k);\n";
  const found = await hints(text, "26");
  assert.deepEqual(
    found.map(({ usage, severity, change }) => [usage.line, severity, change?.risk]),
    [
      [3, "breaking", "low"],
      [4, "breaking", "high"],
      [6, "breaking", "high"],
    ],
    "two deprecations of url.parse give one hint",
  );
  assert.match(found[0].message, /^Node\.js 26: .*Quick Fix: Replace util\.isBoolean\(\)/);
  assert.match(found[2].message, /Quick Fix: Replace crypto\.createCipher\(\).*existing data stays readable/);
  assert.match(applyChanges(text, found.flatMap((hint) => hint.change ?? [])), /typeof x === 'boolean';\nnew URL\(a\)\.port;/);

  const later = await hints("util.toUSVString(x);".replace(/^/, "const util = require('util');"), "26", "sequential");
  assert.deepEqual(later.map(({ change }) => change), [undefined], "the replacement does not exist at the first stage");
  assert.equal((await hints(text, "26", "sequential"))[0].change.risk, "low", "a later stage needs it, and it works now");
  assert.ok(!(await hints(text, "16")).some((hint) => hint.severity === "breaking" && hint.usage.line === 3), "not removed yet");
  assert.deepEqual(await hints("const x = 1;", "26"), []);
  assert.equal(await analyzer.analyzeText("a.js", "const util = require('util'); util.isArray(;"), undefined);
});
