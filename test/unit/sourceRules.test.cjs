// Every source rule is tested with its fixtures in test/fixtures/source-rules/<rule id>.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { before, test } = require("node:test");
const { applyChanges, applyEdits, combineChanges, invertEdits } = require("../../out/codemod/generator/textEdits.js");
const { parseSource } = require("../../out/codemod/parser/sourceParser.js");
const { transformSource } = require("../../out/codemod/transformer/transformSource.js");
const { RuleIndex } = require("../../out/codemod/transformer/ruleIndex.js");
const { loadKnowledge } = require("../../out/rules/loader/rulePackLoader.js");
const { isInEffect } = require("../../out/rules/matcher/versionWindow.js");
const { createPlanner, fixture, rulesPath } = require("../helpers.cjs");

const root = fixture("source-rules");
let rules;
before(async () => {
  rules = (await loadKnowledge(rulesPath)).sourcePacks.flatMap((pack) => pack.rules);
});

function transform(file, text, selected) {
  const parsed = parseSource(file, text);
  assert.equal(parsed.syntaxError, undefined, `${file} parses`);
  return transformSource({ file, text, hash: "hash" }, parsed, new RuleIndex(selected));
}

/** Lines that carry a `// manual` or `// possible` marker. */
const marked = (text, marker) =>
  text.split(/\r?\n/).flatMap((line, index) => (line.endsWith(`// ${marker}`) ? [index + 1] : []));
const linesOf = (usages) => [...new Set(usages.map((usage) => usage.line))].sort((a, b) => a - b);

function readFixture(id, name) {
  const file = fs.readdirSync(path.join(root, id)).find((entry) => entry.startsWith(`${name}.`));
  return file && { file, text: fs.readFileSync(path.join(root, id, file), "utf8").replaceAll("\r\n", "\n") };
}

test("every rule has fixtures and every fixture has a rule", () => {
  assert.deepEqual(fs.readdirSync(root).sort(), rules.map((rule) => rule.id).sort());
  for (const rule of rules) {
    assert.ok(readFixture(rule.id, "negative"), rule.id);
    assert.equal(Boolean(readFixture(rule.id, "expected")), rule.patterns.some((pattern) => pattern.fix), rule.id);
  }
});

test("each rule produces its expected output and reports the rest", () => {
  for (const rule of rules) {
    const { file, text } = readFixture(rule.id, "input");
    const { usages, changes } = transform(file, text, [rule]);
    const expected = readFixture(rule.id, "expected")?.text ?? text;
    assert.equal(applyChanges(text, changes), expected, rule.id);

    const manual = usages.filter((usage) => !usage.changeId);
    assert.deepEqual(linesOf(manual.filter((usage) => usage.certainty === "certain")), marked(text, "manual"), rule.id);
    assert.deepEqual(linesOf(manual.filter((usage) => usage.certainty === "possible")), marked(text, "possible"), rule.id);
    assert.ok(manual.every((usage) => usage.manualReason.trim().length > 10), rule.id);
    assert.ok(usages.length > 0, rule.id);
  }
});

test("no rule reports its negative fixture", () => {
  for (const rule of rules) {
    const { file, text } = readFixture(rule.id, "negative");
    assert.deepEqual(transform(file, text, [rule]).usages, [], rule.id);
  }
});

test("applying the changes leaves nothing to change", () => {
  for (const rule of rules) {
    const expected = readFixture(rule.id, "expected");
    if (expected) {
      assert.deepEqual(transform(expected.file, expected.text, [rule]).changes, [], rule.id);
    }
  }
});

test("all rules together give the same output as each rule alone", () => {
  for (const rule of rules) {
    const { file, text } = readFixture(rule.id, "input");
    const own = transform(file, text, rules).changes.filter((change) => change.sourceRuleId === rule.id);
    assert.equal(applyChanges(text, own), readFixture(rule.id, "expected")?.text ?? text, rule.id);
  }
});

test("every single change is valid on its own, keeps line endings and can be undone exactly", () => {
  let checked = 0;
  for (const rule of rules) {
    const { file, text } = readFixture(rule.id, "input");
    const windows = text.replaceAll("\n", "\r\n");
    const { changes } = transform(file, windows, [rule]);
    for (const selection of [changes, ...changes.map((change) => [change]), ...changes.map((change) => changes.filter((item) => item !== change))]) {
      const edits = combineChanges(windows, selection);
      const result = applyEdits(windows, edits);
      assert.equal(parseSource(file, result).syntaxError, undefined, `${rule.id}: ${result}`);
      assert.doesNotMatch(result, /[^\r]\n/, rule.id);
      assert.equal(applyEdits(result, invertEdits(windows, edits)), windows, rule.id);
      checked += 1;
    }
  }
  assert.ok(checked > 200);
});

test("names of one import can be removed in any combination", () => {
  const text = "import { isArray, isNull, inspect, isString } from 'util';\nisArray(a); isNull(b); isString(c); inspect(d);\n";
  const { changes } = transform("a.mjs", text, rules);
  assert.equal(changes.length, 3);
  const importLine = (selection) => applyChanges(text, selection).split("\n")[0];
  const [array, nul, string] = changes;
  assert.equal(importLine([array]), "import { isNull, inspect, isString } from 'util';");
  assert.equal(importLine([nul]), "import { isArray, inspect, isString } from 'util';");
  assert.equal(importLine([string]), "import { isArray, isNull, inspect } from 'util';");
  assert.equal(importLine([array, nul]), "import { inspect, isString } from 'util';");
  assert.equal(importLine(changes), "import { inspect } from 'util';");
  const only = "import { isNull, isArray } from 'util';\n\nisArray(a); isNull(b);\n";
  assert.equal(applyChanges(only, transform("a.mjs", only, rules).changes), "\nArray.isArray(a); b === null;\n");
});

test("a replacement exists in every release that first needs it", async () => {
  const { registry, assessor } = await createPlanner();
  const releases = assessor.catalog.lines.flatMap((line) => line.releases);
  for (const sourceRule of rules) {
    const breaking = registry.rules.filter(
      (rule) => rule.severity === "breaking" && registry.sourceRulesFor(rule.id).includes(sourceRule),
    );
    for (const { fix } of sourceRule.patterns) {
      if (fix) {
        assert.ok(fix.availableSince.every((version) => releases.includes(version)), `${sourceRule.id} names a real release`);
        for (const rule of breaking) {
          for (const release of releases.filter((version) => isInEffect(rule, version))) {
            assert.ok(isInEffect({ effectiveIn: fix.availableSince }, release), `${sourceRule.id} at ${release}`);
          }
        }
      }
    }
  }
});
