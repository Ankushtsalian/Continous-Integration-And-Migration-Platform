const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { testExample } = require("../../out/codemod/testExample.js");
const { SourceCodeAnalyzer } = require("../../out/codemod/SourceCodeAnalyzer.js");
const { renderDashboard } = require("../../out/providers/dashboard/dashboardView.js");
const { compareWithTeam, findShareable } = require("../../out/rules/imported/compareWithTeam.js");
const { ImportedPackStore } = require("../../out/rules/imported/ImportedPackStore.js");
const { KnowledgeBase } = require("../../out/rules/imported/KnowledgeBase.js");
const { loadKnowledge } = require("../../out/rules/loader/rulePackLoader.js");
const { hashDocument, TeamFolder } = require("../../out/rules/imported/TeamFolder.js");
const { rulesPath, temporaryWorkspace } = require("../helpers.cjs");

const NOTHING = { known: {}, declined: [] };
const RULE = "DEP0106-removed";
const SOLUTION_ID = `learned/${RULE}/solution`;
const FIX = {
  rule: RULE, solution: "Use the other function.",
  match: { kind: "member", module: "crypto", names: ["createCipher"], use: "call" },
  fix: { action: { kind: "rename", to: "createCipheriv" }, availableSince: ["0.1.94"] },
  before: "require('crypto').createCipher(a, b);", after: "require('crypto').createCipheriv(a, b);",
};

/** One shared folder, and any number of people with a CIMP of their own. */
async function createTeam(context) {
  const root = await temporaryWorkspace(context, { "team/readme.txt": "x" });
  const directory = path.join(root, "team");
  const bundled = await loadKnowledge(rulesPath);
  const logger = { log: () => undefined };
  const person = (name) =>
    new KnowledgeBase(
      bundled,
      new ImportedPackStore(path.join(root, name), logger),
      { verify: async (rules) => void new SourceCodeAnalyzer(rules), testExample },
      logger,
    );
  const learn = async (knowledge, ...lessons) => {
    const { selection, problems } = await knowledge.learn(JSON.stringify(lessons));
    assert.deepEqual(problems, []);
    if (selection) {
      await knowledge.install(selection);
    }
    return selection;
  };
  const folder = new TeamFolder(directory);
  const share = async (knowledge) => {
    for (const { item, replaces } of findShareable(await folder.read(), knowledge.imported)) {
      await folder.write(item.id, item.document, replaces);
    }
  };
  const compare = async (knowledge, memory = NOTHING) => compareWithTeam(await folder.read(), knowledge.imported, memory);
  return { directory, folder, person, learn, share, compare };
}

test("a fix that one person got from Claude becomes an automatic fix for another", async (context) => {
  const { directory, folder, person, learn, share, compare } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(anna, FIX, { rule: RULE, solution: "Derive the key first." });
  await share(anna);
  const names = fs.readdirSync(directory).filter((name) => name.endsWith(".json"));
  assert.equal(names.length, 2, "one file for each pack");
  assert.ok(names.every((name) => /^learned_DEP0106-removed_[\w.-]+-[0-9a-f]{8}\.json$/.test(name)));
  assert.deepEqual(findShareable(await folder.read(), anna.imported), []);

  const { offers } = await compare(ben);
  assert.deepEqual(offers.map(({ isNews, isSafe, isConflict, local }) => [isNews, isSafe, isConflict, local]), [[true, true, false, undefined], [true, true, false, undefined]]);
  const { selection, problems } = await ben.inspectShared(offers.map(({ file }) => file));
  assert.deepEqual(problems, []);
  await ben.install(selection);
  const { changes } = await new SourceCodeAnalyzer(ben.registry.sourceRules).analyzeText("a.js", "require('crypto').createCipher(a, b);\n");
  assert.equal(changes.length, 1);
  assert.equal(changes[0].risk, "high");
  const after = await compare(ben);
  assert.deepEqual(after.offers, []);
  assert.equal(Object.keys(after.memory.known).length, 2, "the common version is remembered");

  // The files are ordinary rule packs.
  const carla = person("carla");
  await carla.install(await carla.inspect(names.map((name) => path.join(directory, name))));
  assert.deepEqual((await compare(carla)).offers, []);
});

test("CIMP knows who changed a rule", async (context) => {
  const { person, learn, share, compare } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(anna, { rule: RULE, solution: "First." });
  await share(anna);
  await ben.install((await ben.inspectShared((await compare(ben)).offers.map(({ file }) => file))).selection);
  const { memory } = await compare(ben);

  await learn(anna, { rule: RULE, solution: "Second." });
  assert.deepEqual((await compare(anna, (await compare(ben)).memory)).offers.map(({ isNews }) => isNews), [false], "her own change is no news to her");
  await share(anna);
  const [update] = (await compare(ben, memory)).offers;
  assert.deepEqual([update.isNews, update.isSafe, update.local.id], [true, true, SOLUTION_ID], "he changed nothing, so it can replace his copy");
  const [declined] = (await compare(ben, { ...memory, declined: [update.file.hash] })).offers;
  assert.deepEqual([declined.isNews, declined.isSafe], [false, false], "still listed, but not announced or selected");
  const [unknown] = (await compare(ben)).offers;
  assert.equal(unknown.isSafe, false, "without a common version, it could be his own work");
});

test("an older answer of Claude does not replace what the person took over from the team", async (context) => {
  const { person, learn, share, compare } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(ben, { rule: RULE, solution: "From Ben." });
  await learn(anna, { rule: RULE, solution: "From Anna." });
  await share(anna);
  await ben.install((await ben.inspectShared((await compare(ben)).offers.map(({ file }) => file))).selection);
  assert.equal(await learn(ben, { rule: RULE, solution: "From Ben." }), undefined);
  assert.deepEqual(ben.registry.solutionsFor(RULE), ["From Anna."]);
});

test("two versions from a synchronization conflict are both shown, and sharing one settles it", async (context) => {
  const { directory, folder, person, learn, share, compare } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(anna, { rule: RULE, solution: "From Anna." });
  await share(anna);
  const [name] = fs.readdirSync(directory).filter((item) => item.endsWith(".json"));
  const text = fs.readFileSync(path.join(directory, name), "utf8");
  fs.writeFileSync(path.join(directory, name.replace(".json", "-PC2.json")), text.replace("From Anna.", "From Dan."));
  fs.writeFileSync(path.join(directory, name.replace(".json", "-PC3.json")), text);

  const { offers } = await compare(ben);
  assert.deepEqual(offers.map(({ isConflict, isSafe }) => [isConflict, isSafe]), [[true, false], [true, false]], "the same content counts once, and nobody is preferred");
  assert.equal((await compare(anna)).offers.length, 1);
  await share(anna);
  assert.equal((await folder.read()).files.length, 1);
  assert.deepEqual((await compare(anna)).offers, []);
});

test("a rule counts as removed only if the folder is complete", async (context) => {
  const { directory, person, learn, share, compare } = await createTeam(context);
  const anna = person("anna");
  await learn(anna, FIX, { rule: RULE, solution: "Derive the key first." });
  await share(anna);
  const { memory } = await compare(anna);
  const name = fs.readdirSync(directory).find((item) => item.includes("_solution-"));
  const others = fs.readdirSync(directory).filter((item) => item.endsWith(".json") && item !== name);
  fs.rmSync(path.join(directory, name));
  assert.deepEqual((await compare(anna, memory)).removed.map(({ id }) => id), [SOLUTION_ID]);
  assert.deepEqual((await compare(anna)).removed, [], "a rule that was never shared is not removed");

  fs.writeFileSync(path.join(directory, "half.json"), '{ "schema');
  assert.deepEqual((await compare(anna, memory)).removed, [], "a file is still being synchronized");
  fs.rmSync(path.join(directory, "half.json"));
  others.forEach((item) => fs.rmSync(path.join(directory, item)));
  assert.deepEqual((await compare(anna, memory)).removed, [], "the folder is empty");
  assert.equal(await new TeamFolder(path.join(directory, "missing")).read(), undefined);
});

test("unusable and manipulated files stop no other rule", async (context) => {
  const { directory, folder, person, learn, share } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(anna, FIX, { rule: RULE, solution: "Derive the key first." });
  await share(anna);
  const write = (name, value) => fs.writeFileSync(path.join(directory, name), typeof value === "string" ? value : JSON.stringify(value));
  write("broken.json", "{");
  write("other.json", { hello: 1 });
  write("~$lock.json", "{");
  fs.mkdirSync(path.join(directory, "folder.json"));
  const { document } = (await folder.read()).files.find(({ pack }) => pack.rules.length > 0);
  const copy = (id, change) => {
    const result = structuredClone(document);
    result.id = `learned/${RULE}/${id}`;
    result.rules[0].id = result.id;
    change(result);
    write(`${id}.json`, result);
  };
  copy("low", ({ rules }) => (rules[0].patterns[0].fix.risk = "low"));
  copy("untested", (item) => delete item.example);
  copy("wrong", ({ example }) => (example.after = "other();"));

  const content = await folder.read();
  assert.deepEqual(content.problems.map(({ fileName }) => fileName).sort(), ["broken.json", "folder.json", "other.json"]);
  const { selection, problems } = await ben.inspectShared(content.files);
  assert.equal(selection.packs.length, 2);
  const reason = (id) => problems.find((item) => item.id.endsWith(id)).reason;
  assert.match(reason("/low"), /high risk/);
  assert.match(reason("/untested"), /needs its example/);
  assert.match(reason("/wrong"), /gives this instead/);
  assert.deepEqual(ben.imported, [], "a check changes nothing");
});

test("file names stay inside the folder, and the dashboard offers sharing only with a folder", async (context) => {
  const { directory, folder } = await createTeam(context);
  await folder.write("../../outside", { a: 1 }, []);
  await folder.write("a/b", { a: 1 }, []);
  await folder.write("a_b", { a: 1 }, []);
  assert.equal(fs.readdirSync(directory).filter((name) => name.endsWith(".json")).length, 3);
  assert.equal(hashDocument({ a: 1 }), hashDocument(JSON.parse('{ "a": 1 }')));

  const page = (teamFolder) =>
    renderDashboard({ state: undefined, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true }, ...(teamFolder ? { teamFolder } : {}) }).rules;
  assert.doesNotMatch(page(), /shareRules|getTeamRules/);
  assert.match(page("C:\\Team <b>"), /C:\\Team &lt;b&gt;[\s\S]*shareRules[\s\S]*getTeamRules/);
});
