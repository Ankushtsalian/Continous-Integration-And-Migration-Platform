// What an assistant changes can be compared and taken back like a migration of CIMP.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { HandoverTracker } = require("../../out/core/migration-executor/HandoverTracker.js");
const { SnapshotStore } = require("../../out/rollback/SnapshotStore.js");
const { buildTree } = require("../../out/providers/sidebar/treeModel.js");
const { renderDashboard } = require("../../out/providers/dashboard/dashboardView.js");
const { createSession, temporaryWorkspace } = require("../helpers.cjs");

const PROJECT = {
  "package.json": '{ "name": "app" }', ".nvmrc": "14.21.3\n", ".env": "A=do-not-read",
  "src/a.js": "a();\n", "src/b.js": "b();\n", "src/c.js": "require('util').isArray(c);\n", "src/d.js": "d();\n",
};

async function setUp(context, now) {
  const root = await temporaryWorkspace(context, PROJECT);
  const storage = await temporaryWorkspace(context, {});
  const logger = { log: () => undefined };
  const store = new SnapshotStore(storage, logger);
  const { session } = await createSession({ storage, ...(now ? { handovers: new HandoverTracker(store, logger, now) } : {}) });
  await session.analyze(root);
  session.setTarget("24");
  const write = (file, text) => fs.writeFile(path.join(root, file), text);
  const read = (file) => fs.readFile(path.join(root, file), "utf8");
  const saved = async (run) => (await fs.readdir(path.join(storage, (await fs.readdir(storage))[0], run.id))).filter((name) => name.endsWith(".original"));
  return { root, storage, session, write, read, saved };
}

test("changed, deleted and new files are found, and the old content comes back", async (context) => {
  const { root, session, write, read, saved } = await setUp(context);
  const open = await session.startHandover();
  assert.equal(open.status, "open");
  assert.ok(!open.tracked.some(({ path: file }) => file === ".env"), "secrets are not copied");
  assert.equal((await session.startHandover()).id, open.id, "a second list continues the same handover");
  assert.deepEqual(session.state.runs[0].files, []);

  await write("src/a.js", "changed();\n");
  await fs.rm(path.join(root, "src/b.js"));
  await write("src/new.js", "created();\n");
  await session.analyze(root);
  const [run] = session.state.runs;
  assert.deepEqual([run.files.map((file) => file.path), run.created], [["src/a.js", "src/b.js"], ["src/new.js"]]);
  assert.deepEqual(await session.compareWithSnapshot(run.id, "src/a.js"), { original: "a();\n", proposed: "changed();\n" });
  assert.deepEqual(await session.compareWithSnapshot(run.id, "src/b.js"), { original: "b();\n", proposed: "" });
  assert.match(JSON.stringify(buildTree(session.state)), /Claude: Node\.js 14\.21\.3 to 24/);
  const dashboard = renderDashboard({ state: session.state, targets: [], importedPacks: [], filter: { severity: "all", openOnly: true } });
  assert.match(dashboard.header, /2 files, and 1 new\..*reviewClaude/s);

  const { restored, conflicts } = await session.rollback(run.id);
  assert.deepEqual([restored, conflicts], [["src/a.js", "src/b.js"], []]);
  assert.deepEqual([await read("src/a.js"), await read("src/b.js"), await read("src/new.js")], ["a();\n", "b();\n", "created();\n"]);
  assert.equal(session.state.runs[0].status, "rolled-back");
  assert.equal((await saved(run)).length, 2, "only changed files are kept");
});

test("edits after the review are protected from a rollback", async (context) => {
  const { session, write, read } = await setUp(context);
  await session.startHandover();
  await write("src/a.js", "claude();\n");
  await write("src/b.js", "claude();\n");
  await session.finishHandover();
  const [run] = session.state.runs;
  assert.deepEqual([run.status, run.tracked], ["applied", undefined]);
  await write("src/a.js", "mine();\n");
  const { restored, conflicts } = await session.rollback(run.id);
  assert.deepEqual([restored, conflicts.map((item) => item.path)], [["src/b.js"], ["src/a.js"]]);
  assert.equal(await read("src/a.js"), "mine();\n");
});

test("a deleted file is not brought back over a new one", async (context) => {
  const { root, session, write, read } = await setUp(context);
  await session.startHandover();
  await fs.rm(path.join(root, "src/b.js"));
  await session.finishHandover();
  const [run] = session.state.runs;
  await write("src/b.js", "mine();\n");
  assert.equal((await session.rollback(run.id)).conflicts.length, 1);
  assert.equal(await read("src/b.js"), "mine();\n");
});

test("what CIMP changes does not count as the work of Claude", async (context) => {
  const { session, write, read } = await setUp(context);
  await session.startHandover();
  await write("src/a.js", "claude();\n");
  const [{ change }] = session.state.codeChanges;
  session.decide([change.id], "approved", [change.id]);
  await session.applyApproved([change.id]);
  const [own, claude] = session.state.runs;
  assert.deepEqual([own.author, own.files.map((file) => file.path)], [undefined, ["src/c.js"]]);
  assert.deepEqual([claude.author, claude.status, claude.files.map((file) => file.path)], ["claude", "applied", ["src/a.js"]]);
  await session.rollback(own.id);
  assert.deepEqual([await read("src/a.js"), await read("src/c.js")], ["claude();\n", PROJECT["src/c.js"]]);
});

test("the handover ends by itself when Claude's check prints DONE, and not with an older DONE", async (context) => {
  const team = await temporaryWorkspace(context, {});
  const root = await temporaryWorkspace(context, PROJECT);
  const storage = await temporaryWorkspace(context, {});
  const { session } = await createSession({ storage, handoverFolder: () => team });
  await session.analyze(root);
  session.setTarget("24");
  // A DONE of an earlier handover.
  await fs.writeFile(path.join(team, "tasks.md"), "# Node.js 14.21.3 to 24: 1 task\n\n- [x] T1 `a`\n");
  await fs.writeFile(path.join(team, "tasks.done.json"), JSON.stringify({ files: {} }));
  const old = new Date(Date.now() - 60_000);
  await fs.utimes(path.join(team, "tasks.done.json"), old, old);

  await session.startHandover();
  await fs.writeFile(path.join(root, "src/a.js"), "claude();\n");
  await session.analyze(root);
  assert.equal(session.state.runs[0].status, "open", "the older DONE does not end it");

  await fs.writeFile(path.join(team, "tasks.done.json"), JSON.stringify({ files: {} }));
  await session.analyze(root);
  const [run] = session.state.runs;
  assert.deepEqual([run.status, run.author, run.files.map((file) => file.path)], ["applied", "claude", ["src/a.js"]], "kept, and can still be rolled back");
});

test("a handover without changes leaves nothing behind, and one that stays open ends after a day", async (context) => {
  let now = new Date();
  const { root, session, write } = await setUp(context, () => now);
  await session.startHandover();
  await session.finishHandover();
  assert.deepEqual(session.state.runs, []);
  await session.startHandover();
  await write("src/a.js", "claude();\n");
  now = new Date(now.getTime() + 25 * 60 * 60 * 1000);
  await session.analyze(root);
  assert.equal(session.state.runs[0].status, "applied");
});
