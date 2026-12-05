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
    // Two rules can share one change, so the uses of the rule decide which changes are its own.
    const { usages, changes } = transform(file, text, rules);
    const ids = usages.filter((usage) => usage.sourceRuleId === rule.id).map((usage) => usage.changeId);
    const own = changes.filter((change) => ids.includes(change.id));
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
  assert.equal(applyChanges(only, transform("a.mjs", only, rules).changes), "Array.isArray(a); b === null;\n");
  // An import between blank lines leaves one blank line, not two.
  const middle = "'use strict';\n\nimport { isNull } from 'util';\n\nisNull(b);\n";
  assert.equal(applyChanges(middle, transform("a.mjs", middle, rules).changes), "'use strict';\n\nb === null;\n");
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

test("replacements behave like the original on this Node.js version", async () => {
  const run = async (file, code, names, values) => {
    const transformed = applyChanges(code, transform(file, code, rules).changes);
    assert.notEqual(transformed, code);
    const evaluate = (body) => new Function("require", ...names, `return (async () => { ${body} })()`)(require, ...values);
    assert.deepEqual(await evaluate(transformed), await evaluate(code), transformed);
  };
  const request = "const url = require('url'); const p = url.parse(req.url, true); return [p.pathname, p.query.id, p.path, { ...p.query }];";
  for (const url of ["/", "/a/b?id=1&x=%20y", "/a?id=", "//host/path?id=2", "/%E4?id=a+b", "/a;b=c?id=x%26y"]) {
    await run("a.js", request, ["req"], [{ url }]);
  }
  const address = "const url = require('url'); const p = url.parse(address); return [p.protocol, p.hostname, p.pathname, p.href, p.host];";
  for (const value of ["https://example.com/a?b=1#c", "http://localhost:3000/", "redis://cache:6379/0"]) {
    await run("a.js", address, ["address"], [value]);
  }
  for (const input of [4, "text", [1, 2], Buffer.from("x")]) {
    await run("a.js", "return new Buffer(input).length;", ["input"], [input]);
  }
  const exists = "const fs = require('fs'); return new Promise((resolve) => fs.exists(file, (found) => resolve(found)));";
  await run("a.js", exists, ["file"], [__filename]);
  await run("a.js", exists, ["file"], [path.join(__dirname, "missing")]);
});

test("every deprecation in code has an automatic fix or a known solution, so it needs no assistant", async () => {
  const { registry } = await createPlanner();
  const missing = registry.rules.filter(
    (rule) =>
      rule.detection.kind === "source-code" &&
      /^DEP\d{4}-/.test(rule.id) &&
      !registry.sourceRulesFor(rule.id).some(({ patterns }) => patterns.some(({ fix }) => fix)) &&
      registry.solutionsFor(rule.id).length === 0,
  );
  assert.deepEqual(missing.map(({ id }) => id), []);
});

test("replacements of removed crypto and tls functions give what the old ones gave", () => {
  const run = (code) => {
    const transformed = applyChanges(code, transform("a.js", code, rules).changes);
    assert.notEqual(transformed, code);
    const module = { exports: undefined };
    new Function("require", "module", transformed)(require, module);
    return module.exports;
  };
  // Made with `openssl enc -<cipher> -md md5 -nosalt`, which derives the key like crypto.createCipher().
  for (const [cipher, password, encrypted] of [
    ["aes-256-cbc", "secret", "fb091339ac4f735d3ede96500ecedf2fcb55289d76214a1117bbf4a0f197a418"],
    ["aes-128-ecb", "pässword", "8114948afb45dc8dad331afcc09957899505e679d0a1c5850b6c764bf296b88b"],
    ["aes-256-ctr", "secret", "3295189f8f63b8b37f5c8308d9616022f56c127b62985cf1"],
  ]) {
    const values = JSON.stringify([cipher, password, encrypted]);
    assert.equal(
      run(`const crypto = require('crypto');\nconst [cipher, password] = ${values};\nconst c = crypto.createCipher(cipher, password);\nmodule.exports = Buffer.concat([c.update('hello world, stored data'), c.final()]).toString('hex');`),
      encrypted,
      cipher,
    );
    assert.equal(
      run(`const crypto = require('crypto');\nconst [cipher, password, data] = ${values};\nconst d = crypto.createDecipher(cipher, password);\nmodule.exports = Buffer.concat([d.update(data, 'hex'), d.final()]).toString();`),
      "hello world, stored data",
      cipher,
    );
  }
  assert.deepEqual(
    { ...run("const tls = require('tls');\nmodule.exports = tls.parseCertString('C=US\\nOU=a\\nOU=b\\nCN=x=y\\n=z');") },
    { C: "US", OU: ["a", "b"], CN: "x=y" },
  );
  assert.deepEqual(
    run("const crypto = require('crypto');\nmodule.exports = [crypto._toBuf('é'), crypto._toBuf('ff', 'hex'), crypto._toBuf(7)];"),
    [Buffer.from("é"), Buffer.from([255]), 7],
  );
});

test("a built-in module whose every use is replaced is no longer imported", () => {
  const cases = [
    ["a.js", "const util = require('util');\nutil.isArray(a);\nutil.isNull(b);\n", "Array.isArray(a);\nb === null;\n"],
    ["a.mjs", "import util from 'node:util';\nutil.isArray(a);\n", "Array.isArray(a);\n"],
    ["a.mjs", "import * as util from 'util';\nutil.isArray(a);\n", "Array.isArray(a);\n"],
  ];
  for (const [file, text, expected] of cases) {
    const { changes } = transform(file, text, rules);
    assert.equal(applyChanges(text, changes), expected, text);
    // Any subset of the changes is valid, and the import stays while a use is left.
    for (const change of changes) {
      const result = applyChanges(text, [change]);
      assert.equal(result.includes("util"), changes.length > 1, result);
    }
  }
  // Other uses, other names in the statement and project files keep the import.
  for (const text of [
    "const util = require('util');\nutil.isArray(a);\nutil.inspect(b);\n",
    "const util = require('util'), x = 1;\nutil.isArray(a);\n",
    "const util = require('./util');\nutil.isArray(a);\n",
  ]) {
    const { changes } = transform("a.js", text, rules);
    assert.match(applyChanges(text, changes), /require\(/, text);
  }
});
