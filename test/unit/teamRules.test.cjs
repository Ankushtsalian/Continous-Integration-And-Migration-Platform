const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { checkEvidence } = require("../../out/codemod/fixEvidence.js");
const { SourceCodeAnalyzer } = require("../../out/codemod/SourceCodeAnalyzer.js");
const { renderDashboard } = require("../../out/providers/dashboard/dashboardView.js");
const { findShareable } = require("../../out/rules/imported/compareWithTeam.js");
const { syncWithTeam } = require("../../out/rules/imported/syncWithTeam.js");
const { ImportedPackStore } = require("../../out/rules/imported/ImportedPackStore.js");
const { KnowledgeBase } = require("../../out/rules/imported/KnowledgeBase.js");
const { loadKnowledge, parsePack } = require("../../out/rules/loader/rulePackLoader.js");
const { hashDocument, TeamFolder } = require("../../out/rules/imported/TeamFolder.js");
const { rulesPath, temporaryWorkspace } = require("../helpers.cjs");

const NO_CHANGE = { received: 0, shared: 0, removedHere: 0, removedThere: 0 };
const RULE = "DEP0106-removed";
const SOLUTION_ID = "learned/DEP0106/solution";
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
      { verify: async (rules) => void new SourceCodeAnalyzer(rules), checkEvidence: (rule) => checkEvidence(rule) },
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
  // What each person's CIMP remembers about the folder.
  const memories = new Map();
  // Share with Team: both directions. `receive` is the automatic run, which never writes the folder.
  const run = async (knowledge, idle, outgoing) => {
    const outcome = await syncWithTeam(folder, knowledge, memories.get(knowledge) ?? { known: {}, declined: [] }, idle, outgoing);
    memories.set(knowledge, outcome.memory);
    return outcome;
  };
  const sync = async (knowledge, idle = true) => {
    const { result: { pending, ...result }, ...rest } = await run(knowledge, idle, true);
    assert.equal(pending, 0, "Share leaves nothing waiting");
    return { ...rest, result };
  };
  const receive = (knowledge) => run(knowledge, true, false);
  const share = (knowledge) => sync(knowledge);
  /** A change by hand to the solution that the person has, for example from an imported file. */
  const edit = async (knowledge, text) => {
    const { document } = knowledge.imported.find(({ id }) => id === SOLUTION_ID);
    const changed = { ...document, solutions: document.solutions.map((item) => ({ ...item, text })) };
    const { selection, problems } = await knowledge.inspectShared([{ fileName: "edited.json", document: changed, pack: parsePack(changed) }]);
    assert.deepEqual(problems, []);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await knowledge.install(selection);
  };
  return { directory, folder, person, learn, share, sync, receive, edit };
}

test("a fix that one person got from Claude becomes an automatic fix for another", async (context) => {
  const { directory, folder, person, learn, sync } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(anna, FIX, { rule: RULE, solution: "Derive the key first." });
  assert.deepEqual((await sync(anna)).result, { received: 0, shared: 2, removedHere: 0, removedThere: 0 });
  const names = fs.readdirSync(directory).filter((name) => name.endsWith(".json"));
  assert.equal(names.length, 2, "one file for each pack");
  assert.ok(names.every((name) => /^learned_DEP0106_[\w.-]+-[0-9a-f]{8}\.json$/.test(name)));
  assert.deepEqual(findShareable(await folder.read(), anna.imported), []);

  assert.deepEqual((await sync(ben)).result, { received: 2, shared: 0, removedHere: 0, removedThere: 0 });
  const { changes } = await new SourceCodeAnalyzer(ben.registry.sourceRules).analyzeText("a.js", "require('crypto').createCipher(a, b);\n");
  assert.equal(changes.length, 1);
  assert.equal(changes[0].risk, "high");
  assert.deepEqual((await sync(ben)).result, NO_CHANGE, "nothing to do once both sides are the same");
  assert.deepEqual((await sync(anna)).result, NO_CHANGE);

  // The files are ordinary rule packs.
  const carla = person("carla");
  await carla.install(await carla.inspect(names.map((name) => path.join(directory, name))));
  assert.deepEqual((await sync(carla)).result, NO_CHANGE);
});

test("the automatic run only brings the team's rules in; this computer's go out only with Share", async (context) => {
  const { directory, edit, person, learn, sync, receive } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  const files = () => fs.readdirSync(directory).filter((name) => name.endsWith(".json")).sort();
  const contents = () => files().map((name) => fs.readFileSync(path.join(directory, name), "utf8"));

  // What Anna learned stays on her computer until she shares it.
  await learn(anna, { rule: RULE, solution: "First." });
  assert.deepEqual((await receive(anna)).result, { ...NO_CHANGE, pending: 1 });
  assert.deepEqual(files(), [], "the automatic run never writes the team folder");
  assert.deepEqual((await receive(anna)).result, { ...NO_CHANGE, pending: 1 }, "it still waits on the next run");
  await sync(anna);
  assert.equal(files().length, 1);
  assert.deepEqual((await receive(anna)).result, { ...NO_CHANGE, pending: 0 });

  // Ben gets it by himself.
  assert.equal((await receive(ben)).result.received, 1);
  assert.deepEqual(ben.registry.solutionsFor(RULE), ["First."]);

  // Ben's own change waits; the folder keeps Anna's version.
  const before = contents();
  await edit(ben, "Ben's.");
  assert.equal((await receive(ben)).result.pending, 1);
  assert.deepEqual(contents(), before);

  // The folder is the source of truth: if the team changed the pack too, its version comes in.
  await learn(anna, { rule: RULE, solution: "Anna's newer." });
  await sync(anna);
  const outcome = await receive(ben);
  assert.deepEqual([outcome.result.received, outcome.result.pending], [1, 0]);
  assert.deepEqual(ben.registry.solutionsFor(RULE), ["Anna's newer."]);

  // A removal here waits for Share too.
  await ben.remove(SOLUTION_ID);
  assert.deepEqual((await receive(ben)).result, { ...NO_CHANGE, pending: 1 });
  assert.equal(files().length, 1, "the team's file stays");
  assert.deepEqual(ben.imported.map(({ id }) => id), [], "and it does not come back by itself");
});

test("a change on either side reaches the other, and the newer one wins if both changed", async (context) => {
  const { edit, directory, person, learn, sync } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(anna, { rule: RULE, solution: "First." });
  await sync(anna);
  await sync(ben);

  // Only Anna changed it: Ben gets her version.
  await learn(anna, { rule: RULE, solution: "Second." });
  assert.equal((await sync(anna)).result.shared, 1);
  assert.equal((await sync(ben)).result.received, 1);
  assert.deepEqual(ben.registry.solutionsFor(RULE), ["Second."]);

  // Only Ben changed it: the folder gets his version.
  await edit(ben, "Third.");
  assert.equal((await sync(ben)).result.shared, 1);
  assert.equal((await sync(anna)).result.received, 1);
  assert.deepEqual(anna.registry.solutionsFor(RULE), ["Third."]);

  // Both changed it: the later change wins on both sides.
  await learn(anna, { rule: RULE, solution: "Anna, earlier." });
  await sync(anna);
  const [name] = fs.readdirSync(directory).filter((item) => item.endsWith(".json"));
  const earlier = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(directory, name), earlier, earlier);
  await edit(ben, "Ben, later.");
  assert.equal((await sync(ben)).result.shared, 1, "his change is newer than the file");
  assert.equal((await sync(anna)).result.received, 1);
  assert.deepEqual(anna.registry.solutionsFor(RULE), ["Ben, later."]);
});

test("an older answer of Claude does not replace what the person took over from the team", async (context) => {
  const { directory, person, learn, sync } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(ben, { rule: RULE, solution: "From Ben." });
  await learn(anna, { rule: RULE, solution: "From Anna." });
  await sync(anna);
  // Ben's version is older than the file, and was never shared.
  const later = new Date(Date.now() + 60_000);
  for (const name of fs.readdirSync(directory).filter((item) => item.endsWith(".json"))) {
    fs.utimesSync(path.join(directory, name), later, later);
  }
  await sync(ben);
  assert.equal(await learn(ben, { rule: RULE, solution: "From Ben." }), undefined);
  assert.deepEqual(ben.registry.solutionsFor(RULE), ["From Anna."]);
});

test("copies from a synchronization conflict become one file", async (context) => {
  const { directory, folder, person, learn, sync } = await createTeam(context);
  const anna = person("anna");
  await learn(anna, { rule: RULE, solution: "From Anna." });
  await sync(anna);
  const [name] = fs.readdirSync(directory).filter((item) => item.endsWith(".json"));
  const text = fs.readFileSync(path.join(directory, name), "utf8");
  fs.writeFileSync(path.join(directory, name.replace(".json", "-PC3.json")), text);
  assert.equal((await sync(anna)).result.shared, 1);
  assert.equal((await folder.read()).files.length, 1);

  // A conflict with another version: the newer file wins.
  fs.writeFileSync(path.join(directory, name.replace(".json", "-PC2.json")), text.replace("From Anna.", "From Dan."));
  const ben = person("ben");
  assert.equal((await sync(ben)).result.received, 1);
  assert.deepEqual(ben.registry.solutionsFor(RULE), ["From Dan."]);
  await sync(ben);
  assert.equal((await folder.read()).files.length, 1);
});

test("a removal on either side reaches the other, but only from a complete folder", async (context) => {
  const { edit, directory, person, learn, sync } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(anna, FIX, { rule: RULE, solution: "Derive the key first." });
  await sync(anna);
  await sync(ben);
  const solution = () => fs.readdirSync(directory).find((item) => item.includes("_solution-"));

  // Removed by Anna: also out of the folder, and then at Ben's.
  await anna.remove(SOLUTION_ID);
  assert.equal((await sync(anna)).result.removedThere, 1);
  assert.equal(solution(), undefined);
  fs.writeFileSync(path.join(directory, "half.json"), '{ "schema');
  assert.equal((await sync(ben)).result.removedHere, 0, "a file is still being synchronized");
  fs.rmSync(path.join(directory, "half.json"));
  assert.equal((await sync(ben)).result.removedHere, 1);
  assert.ok(!ben.imported.some(({ id }) => id === SOLUTION_ID));

  // Removed by hand from the folder, while Ben changed it: his change wins and goes back.
  await learn(anna, { rule: RULE, solution: "Again." });
  await sync(anna);
  await sync(ben);
  fs.rmSync(path.join(directory, solution()));
  await edit(ben, "Changed by Ben.");
  assert.equal((await sync(ben)).result.shared, 1);
  assert.ok(solution());

  // An empty folder is more likely not synchronized yet.
  fs.readdirSync(directory).filter((item) => item.endsWith(".json")).forEach((item) => fs.rmSync(path.join(directory, item)));
  assert.equal((await sync(ben)).result.removedHere, 0);
  assert.equal(await new TeamFolder(path.join(directory, "missing")).read(), undefined);
});

test("while CIMP changes files, only the folder changes", async (context) => {
  const { person, learn, sync } = await createTeam(context);
  const [anna, ben] = [person("anna"), person("ben")];
  await learn(anna, { rule: RULE, solution: "From Anna." });
  await learn(ben, FIX);
  await sync(anna);
  assert.deepEqual((await sync(ben, false)).result, { received: 0, shared: 1, removedHere: 0, removedThere: 0 });
  assert.equal(ben.imported.length, 1);
  assert.equal((await sync(ben)).result.received, 1, "taken over in the next run");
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
    result.id = `learned/DEP0106/${id}`;
    result.rules[0].id = result.id;
    change(result);
    write(`${id}.json`, result);
  };
  copy("low", ({ rules }) => (rules[0].patterns[0].fix.risk = "low"));
  copy("untested", (item) => {
    delete item.example;
    delete item.rules[0].examples;
  });
  copy("wrong", ({ rules }) => (rules[0].examples[0].after = "other();"));

  const content = await folder.read();
  assert.deepEqual(content.problems.map(({ fileName }) => fileName).sort(), ["broken.json", "folder.json", "other.json"]);
  const { selection, problems } = await ben.inspectShared(content.files);
  assert.equal(selection.packs.length, 2);
  const reason = (id) => problems.find((item) => item.id.endsWith(id)).reason;
  assert.match(reason("/low"), /high risk/);
  assert.match(reason("/untested"), /without an example/);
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

  const page = (teamFolder, teamSync) =>
    renderDashboard({ state: undefined, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true }, ...(teamFolder ? { teamFolder } : {}), ...(teamSync ? { teamSync } : {}) }).rules;
  assert.doesNotMatch(page(), /shareRules|getTeamRules/);
  // The team's rules come in by themselves; this computer's go out only with Share.
  assert.match(page("C:\\Team <b>"), /C:\\Team &lt;b&gt;[\s\S]*source of truth[\s\S]*Getting the team's rules…[\s\S]*shareRules[\s\S]*getTeamRules/);
  assert.match(page("C:\\Team", { at: 0, text: "2 rules received.", failed: false, pending: 0 }), /Last checked [^<]*: 2 rules received\./);
  assert.match(page("C:\\Team", { at: 0, text: "The folder cannot be opened.", failed: true, pending: 0 }), /class="notice">Last checked[^<]*The folder cannot be opened\./);
  assert.match(page("C:\\Team", { at: 0, text: "You have the team's rules.", failed: false, pending: 2 }), /2 changes on this computer are not in the team folder yet[\s\S]*class="primary"[^>]*>Share with team \(2\)/);
});
