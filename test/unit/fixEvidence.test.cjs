// Every automatic fix must show evidence: its examples, code it must leave alone, and
// variants that CIMP makes itself, in which the same text is not the API of Node.js.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { before, test } = require("node:test");
const { checkEvidence, contextProbes } = require("../../out/codemod/fixEvidence.js");
const { readRuleModule } = require("../../out/codemod/readRuleModule.js");
const { SourceCodeAnalyzer } = require("../../out/codemod/SourceCodeAnalyzer.js");
const { ImportedPackStore } = require("../../out/rules/imported/ImportedPackStore.js");
const { KnowledgeBase } = require("../../out/rules/imported/KnowledgeBase.js");
const { loadKnowledge, parsePack } = require("../../out/rules/loader/rulePackLoader.js");
const { fixture, rulesPath, temporaryWorkspace } = require("../helpers.cjs");

const compiler = {
  readModule: async (file, text) => readRuleModule(file, text),
  verify: async (rules) => void new SourceCodeAnalyzer(rules),
  checkEvidence: (rule) => checkEvidence(rule),
};

let bundled;
before(async () => {
  bundled = await loadKnowledge(rulesPath);
});

/** A team pack with one fix: `crypto.oldBytes()` becomes `crypto.randomBytes()`. */
function teamPack(rule = {}) {
  return {
    schemaVersion: 1,
    kind: "source-rule-pack",
    technology: "nodejs",
    id: "team-crypto",
    title: "Team fixes",
    rules: [
      {
        id: "team-old-bytes",
        title: "Uses crypto.pseudoRandomBytes",
        appliesTo: ["DEP0115"],
        guidance: "Use crypto.randomBytes.",
        patterns: [
          {
            match: { kind: "member", module: "crypto", names: ["pseudoRandomBytes"], use: "call" },
            fix: { action: { kind: "rename", to: "randomBytes" }, risk: "low", confidence: "high", availableSince: ["0.5.8"] },
          },
        ],
        examples: [
          {
            before: "const crypto = require('crypto');\ncrypto.pseudoRandomBytes(8);\n",
            after: "const crypto = require('crypto');\ncrypto.randomBytes(8);\n",
          },
        ],
        unchanged: ["const tools = require('./tools');\ntools.pseudoRandomBytes(8);\n"],
        ...rule,
      },
    ],
  };
}

async function importPack(context, document) {
  const root = await temporaryWorkspace(context, { "pack.json": JSON.stringify(document) });
  const logger = { log: () => undefined };
  const knowledge = new KnowledgeBase(bundled, new ImportedPackStore(path.join(root, "storage"), logger), compiler, logger);
  return { knowledge, inspect: () => knowledge.inspect([path.join(root, "pack.json")]) };
}

test("every bundled fix gives its expected code, leaves its negative alone and passes every context check", async () => {
  const root = fixture("source-rules");
  const read = (id, name) => {
    const file = fs.readdirSync(path.join(root, id)).find((entry) => entry.startsWith(`${name}.`));
    return { file: file.replace(/^\w+/, "example"), text: fs.readFileSync(path.join(root, id, file), "utf8").replaceAll("\r\n", "\n") };
  };
  let contextChecks = 0;
  const rules = bundled.sourcePacks.flatMap((pack) => pack.rules).filter((rule) => rule.patterns.some(({ fix }) => fix));
  for (const rule of rules) {
    const [input, expected, negative] = ["input", "expected", "negative"].map((name) => read(rule.id, name));
    const evidence = await checkEvidence(rule, {
      examples: [{ before: input.text, after: expected.text, file: input.file }],
      unchanged: [negative],
    });
    assert.deepEqual(evidence.problems, [], rule.id);
    contextChecks += evidence.contextChecks;
  }
  assert.ok(rules.length >= 75);
  assert.ok(contextChecks >= rules.length, `${contextChecks} context checks`);
});

test("context checks put the same text where it is not the API of Node.js", () => {
  const rule = (match) => ({ id: "r", title: "r", appliesTo: ["x"], complete: true, guidance: "g", patterns: [{ match, certainty: "certain" }] });
  const [local, comment] = contextProbes(rule({ kind: "member", module: "fs", names: ["exists"], use: "call" }), "const fs = require('node:fs/promises');\nfs.exists(a);\n");
  assert.equal(local.text, "const fs = require('./fs-local/promises');\nfs.exists(a);\n");
  assert.equal(comment.text, "/*\nconst fs = require('node:fs/promises');\nfs.exists(a);\n*/\n");

  const [global] = contextProbes(rule({ kind: "member", module: "buffer", names: ["Buffer"], use: "invoke" }), "new Buffer(1);\nglobalThis.Buffer(2);\n");
  assert.equal(global.text, "function probe(Buffer) {\nnew Buffer(1);\nscope.Buffer(2);\n}\n");
  // A function cannot contain an import, so code with one keeps its globals.
  const withImport = contextProbes(rule({ kind: "member", module: "global", names: ["setTimeout"], use: "call" }), "import a from 'a';\nsetTimeout(a);\n");
  assert.deepEqual(withImport.map(({ failure }) => failure), ["changes code inside a comment"]);
});

test("a team fix with examples is imported and the confirmation names its evidence", async (context) => {
  const { inspect } = await importPack(context, teamPack());
  const { evidence } = await inspect();
  assert.equal(evidence.fixes, 1);
  assert.equal(evidence.examples, 1);
  assert.equal(evidence.unchanged, 1);
  assert.ok(evidence.contextChecks >= 2, `${evidence.contextChecks} context checks`);
});

test("a fix without evidence, or with evidence that does not hold, is refused", async (context) => {
  const cases = [
    [{ examples: undefined }, /automatic fix without an example/],
    [{ examples: [{ before: "const crypto = require('crypto');\ncrypto.pseudoRandomBytes(8);\n", after: "crypto.other(8);\n" }] }, /Example 1: The fix gives this instead of "after"/],
    [{ examples: [{ before: "const crypto = require('./crypto');\ncrypto.pseudoRandomBytes(8);\n", after: "x" }] }, /Example 1: The match finds nothing/],
    [{ unchanged: ["const crypto = require('crypto');\ncrypto.pseudoRandomBytes(1);\n"] }, /Unchanged code 1 would be changed/],
  ];
  for (const [rule, reason] of cases) {
    const { inspect } = await importPack(context, teamPack(rule));
    await assert.rejects(inspect(), reason);
  }

  // The second fix is never shown to work.
  const second = teamPack();
  second.rules[0].patterns.push({
    match: { kind: "member", module: "crypto", names: ["createCredentials"], use: "call" },
    fix: { action: { kind: "rename", to: "createSecureContext" }, risk: "low", confidence: "high", availableSince: ["0.11.13"] },
  });
  await assert.rejects((await importPack(context, second)).inspect(), /Fix 2 \("rename"\) has no example that uses it/);
});

test("a stored fix without examples is no longer loaded, with the reason", async (context) => {
  const root = await temporaryWorkspace(context, {});
  const logger = { log: () => undefined };
  const store = new ImportedPackStore(path.join(root, "storage"), logger);
  const document = teamPack({ examples: undefined, unchanged: undefined });
  await store.save({ id: "team-crypto", importedAt: "2026-01-01T00:00:00.000Z", fileName: "pack.json", document });
  const failures = await new KnowledgeBase(bundled, store, compiler, logger).load();
  assert.deepEqual(failures.map(({ id }) => id), ["team-crypto"]);
  assert.match(failures[0].reason, /without an example/);
});

test("a learned pack from before 0.19.0 keeps its example next to the rules", () => {
  const document = teamPack({ examples: undefined });
  document.example = { before: "a", after: "b" };
  assert.deepEqual(parsePack(document).rules[0].examples, [{ before: "a", after: "b" }]);
});
