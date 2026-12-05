const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { applyChanges } = require("../../out/codemod/generator/textEdits.js");
const { SourceCodeAnalyzer } = require("../../out/codemod/SourceCodeAnalyzer.js");
const { temporaryWorkspace } = require("../helpers.cjs");

const CODE = "function createCipherCompat(name, password) {\n  const crypto = require('crypto');\n  return crypto.createHash('sha1').update(name + password);\n}";
const rule = (code = CODE) => ({
  id: "r", title: "r", appliesTo: ["DEP0106"], complete: false, guidance: "g",
  patterns: [{ match: { kind: "member", module: "crypto", names: ["createCipher"], use: "any" }, certainty: "certain", fix: { action: { kind: "helper", code }, risk: "high", confidence: "medium", availableSince: ["0.1.0"] } }],
});
const analyzer = new SourceCodeAnalyzer([rule()]);
const fix = async (text, file = "a.js", select = (changes) => changes) => {
  const { usages, changes } = await analyzer.analyzeText(file, text);
  return { usages, changes, result: applyChanges(text, select(changes)) };
};

test("every form of use gets the helper, which is added once and works", async (context) => {
  const call = "('a', 'b').digest('hex')";
  const files = {
    "member.js": `const crypto = require('crypto');\nconsole.log(crypto.createCipher${call});\nconsole.log(crypto.createCipher${call});\n`,
    "name.js": `const { createCipher, randomBytes } = require('crypto');\nconst make = createCipher;\nconsole.log(createCipher${call}, typeof randomBytes);\nconsole.log(make${call});`,
    "windows.js": `'use strict';\r\nconst crypto = require("crypto");\r\nconsole.log(crypto.createCipher${call});\r\n`,
    "module.mjs": `import { createCipher } from 'crypto';\nconsole.log(createCipher${call});\n`,
    "space.mjs": `#!/usr/bin/env node\nimport fs, * as all from 'fs';\nimport * as crypto from 'node:crypto';\nconsole.log(crypto.createCipher${call}, typeof all, typeof fs);\n`,
  };
  const root = await temporaryWorkspace(context, {});
  const expected = require("node:crypto").createHash("sha1").update("ab").digest("hex");
  for (const [name, text] of Object.entries(files)) {
    const { result } = await fix(text, name);
    assert.equal(result.match(/function createCipherCompat/g).length, 1, name);
    assert.doesNotMatch(result, /createCipher\b/, name);
    fs.writeFileSync(path.join(root, name), result);
    const { stdout, stderr } = spawnSync(process.execPath, [path.join(root, name)], { encoding: "utf8" });
    assert.equal(stderr, "", name);
    assert.ok(stdout.startsWith(expected), name);
    assert.equal((await analyzer.analyzeText(name, result)).usages.length, 0, name);
    assert.equal(/[^\r]\n/.test(result), name !== "windows.js", "line endings are kept");
  }
});

test("possible matches inside an added helper are not reported again", async () => {
  const possible = { id: "p", title: "p", appliesTo: ["DEP0001"], complete: false, guidance: "g", patterns: [{ match: { kind: "member", module: "crypto", names: ["createHash"], use: "any" }, certainty: "possible" }] };
  const both = new SourceCodeAnalyzer([rule(), possible]);
  const { result } = await fix("const crypto = require('crypto');\ncrypto.createCipher(1, 2);\n");
  assert.deepEqual((await both.analyzeText("a.js", result)).usages, []);
  assert.equal((await both.analyzeText("a.js", result + "\nfunction other() { return require('crypto').createHash('md5'); }")).usages.length, 1);
});

test("changes can be applied one after the other", async () => {
  const text = "const crypto = require('crypto');\ncrypto.createCipher(1, 2);\ncrypto.createCipher(3, 4);\n";
  const first = await fix(text, "a.js", (changes) => changes.slice(0, 1));
  const second = await fix(first.result);
  assert.equal(second.changes.length, 1);
  assert.equal(second.result, (await fix(text)).result);
});

test("the helper is left out where it could be wrong", async () => {
  const cases = {
    "a.ts": "import * as crypto from 'crypto';\ncrypto.createCipher(1, 2);",
    "taken.js": "const crypto = require('crypto');\nconst createCipherCompat = 1;\ncrypto.createCipher(1, 2);",
    "spread.js": "const crypto = require('crypto');\ncrypto.createCipher(...values);",
    "object.js": "const { createCipher } = require('crypto');\nmodule.exports = { createCipher };",
  };
  for (const [file, text] of Object.entries(cases)) {
    const { changes, usages } = await fix(text, file);
    assert.equal(changes.length, 0, file);
    assert.ok(usages.length > 0 && usages.every(({ manualReason }) => manualReason), file);
  }
});

test("code that is more than a plain helper is refused", () => {
  for (const code of [
    "const a = 1;", "function a() {}\na();", "export function a() {}", "function a( {", "function () {}",
    "function a() { return require('child_process'); }", "function a() { return require('node:vm'); }",
    "function a() { return require('./file'); }", "function a(name) { return require(name); }",
    "function a() { const load = require; return load('fs'); }", "function a(text) { return eval(text); }",
    "function a() { return new Function('x'); }", "function a() { return import('fs'); }",
  ]) {
    assert.throws(() => new SourceCodeAnalyzer([rule(code)]), /helper/i, code);
  }
});
