// An old API can reach a file through other files of the project.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { applyChanges } = require("../../out/codemod/generator/textEdits.js");
const { SourceCodeAnalyzer } = require("../../out/codemod/SourceCodeAnalyzer.js");
const { createTaskList } = require("../../out/core/handoff/claudeTasks.js");
const { createPlanner, createSession, temporaryWorkspace } = require("../helpers.cjs");

async function analyze(files, analyzer) {
  const used = analyzer ?? new SourceCodeAnalyzer((await createPlanner()).registry.sourceRules);
  const result = await used.analyze({ root: "/", readText: async (file) => files[file] }, Object.keys(files));
  const output = (file) => applyChanges(files[file], result.changes.filter((change) => change.file === file));
  return { ...result, analyzer: used, output };
}
const places = ({ usages }) => usages.map(({ file, line, api }) => `${file}:${line} ${api}`);

test("an API is followed through files that pass on its module", async () => {
  const files = {
    "lib/util.js": "module.exports = require('util');\n",
    "lib/index.js": "exports.util = require('./util');\n",
    "src/a.js": "const { isBoolean } = require('../lib/util');\nisBoolean(x);\n",
    "src/b.js": "const { util } = require('../lib');\nutil.isDate(x);\n",
    "src/c.ts": "import util from '../lib/util.js';\nutil.isNull(x);\n",
    "src/d.mjs": "export * from 'util';\nexport function isArray() {}\n",
    "src/e.mjs": "import { isArray, isString } from './d.mjs';\nisArray(x); isString(y);\n",
  };
  const result = await analyze(files);
  assert.deepEqual(places(result), ["src/a.js:2 util.isBoolean", "src/b.js:2 util.isDate", "src/c.ts:2 util.isNull", "src/e.mjs:2 util.isString"]);
  assert.match(result.output("src/a.js"), /\ntypeof x === 'boolean';/);
  assert.match(result.output("src/a.js"), /require\('\.\.\/lib\/util'\)/, "loading the file can have effects");
  assert.equal(result.output("src/b.js"), "const { util } = require('../lib');\nutil.types.isDate(x);\n");
  assert.match(result.output("src/e.mjs"), /import \{ isArray \} from '\.\/d\.mjs';\nisArray\(x\); typeof y === 'string';/);
  assert.equal(result.usages[1].through, "lib/index.js");
});

test("the file that exports an API by name is reported once, with the places that use it", async () => {
  const result = await analyze({
    "lib.js": "exports.isArray = require('util').isArray;\n",
    "a.js": "const { isArray } = require('./lib');\nisArray(x);\n",
    "b.js": "require('./lib').isArray(x);\n",
  });
  assert.deepEqual(places(result), ["lib.js:1 util.isArray"]);
  assert.deepEqual(result.usages[0].usedIn.sort(), ["a.js:2", "b.js:1"]);
  assert.equal(result.output("lib.js"), "exports.isArray = Array.isArray;\n");
  assert.deepEqual(result.changes.map((change) => change.file), ["lib.js"]);
});

test("a name that other files import is never removed", async () => {
  const result = await analyze({
    "lib.mjs": "import * as util from 'util';\nexport const { isString } = util;\n",
    "a.mjs": "import { isString } from './lib.mjs';\nisString(x);\n",
  });
  assert.deepEqual(result.changes, []);
  assert.match(result.usages[0].manualReason, /Other files can import this name/);
});

test("nothing is followed if only running the code would show what is exported", async () => {
  const result = await analyze({
    "condition.js": "if (process.env.X) { module.exports = require('util'); }\n",
    "twice.js": "const u = require('util');\nexports.isDate = u.inspect;\nexports.isDate = () => 1;\n",
    "passed.js": "module.exports = require('util');\nchange(module.exports);\n",
    "circle-a.js": "module.exports = require('./circle-b');\n",
    "circle-b.js": "module.exports = require('./circle-a');\n",
    "use.js": "require('./condition').isArray(1); require('./twice').isDate(1); require('./passed').isArray(1); require('./circle-a').isArray(1); require('./missing').isArray(1);\n",
  });
  assert.deepEqual(places(result), []);
});

test("a change is made again when the file it relies on changes", async () => {
  const files = { "lib.js": "module.exports = require('util');\n", "a.js": "require('./lib').isArray(x);\n" };
  const first = await analyze(files);
  assert.equal(first.changes.length, 1);
  assert.deepEqual((await analyze(files, first.analyzer)).changes, first.changes, "unchanged files give the same result");
  const second = await analyze({ ...files, "lib.js": "module.exports = { isArray: () => 1 };\n" }, first.analyzer);
  assert.deepEqual(second.changes, []);
  const typed = await first.analyzer.analyzeText("a.js", "require('./lib').isString(x);\n");
  assert.deepEqual(typed.usages, [], "the editor uses the last analysis");
});

test("nothing is applied if a file that a change relies on was edited since", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": "{}", ".nvmrc": "14.21.3\n", "lib.js": "module.exports = require('util');\n", "a.js": "require('./lib').isArray(x);\n",
  });
  const { session } = await createSession({ storage: await temporaryWorkspace(context, {}) });
  await session.analyze(root);
  session.setTarget("24");
  const [{ change }] = session.state.codeChanges;
  assert.equal(change.file, "a.js");
  session.decide([change.id], "approved", [change.id]);
  await fs.writeFile(path.join(root, "lib.js"), "module.exports = { isArray: () => 1 };\n");
  await assert.rejects(session.applyApproved([change.id]), /lib\.js has changed since the analysis, and a change relies on it/);
  assert.equal(await fs.readFile(path.join(root, "a.js"), "utf8"), "require('./lib').isArray(x);\n");
});

test("a task for Claude names the files that use the code", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": "{}", ".nvmrc": "14.21.3\n",
    "src/key.js": "const crypto = require('crypto');\nmodule.exports = (key) => crypto.createCipher('aes192', key);\n",
    "src/user.js": "require('./key')('a');\n",
  });
  const { session } = await createSession();
  await session.analyze(root);
  session.setTarget("24");
  assert.match(createTaskList(session.state).content, /At: src\/key\.js:2\. Loaded by: src\/user\.js\./);
});
