// Writing approved changes, taking them back, and surviving failures in between.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { renderMigrationPlan } = require("../../out/core/reporting/planReport.js");
const { WorkspaceReader } = require("../../out/core/workspace/WorkspaceReader.js");
const { WorkspaceWriter } = require("../../out/core/workspace/WorkspaceWriter.js");
const { hashBytes } = require("../../out/utils/hash.js");
const { buildTree } = require("../../out/providers/sidebar/treeModel.js");
const { createSession, temporaryWorkspace } = require("../helpers.cjs");

const PROJECT = {
  "package.json": '{ "name": "app" }',
  ".nvmrc": "14.21.3\n",
  "src/a.js": "const util = require('util');\r\nutil.isBoolean(x); // why\r\nutil.isNull(x);\r\n",
  "src/b.js": "require('util').isBoolean(x);\n",
  "src/c.js": "require('util').isNumber(x);\n",
};

async function setUp(context, files = PROJECT) {
  const root = await temporaryWorkspace(context, files);
  const storage = await temporaryWorkspace(context, {});
  const { session, logs } = await createSession({ storage });
  await session.analyze(root);
  session.setTarget("24");
  return { root, storage, session, logs };
}
const pending = (session) => [...session.state.codeChanges, ...session.state.configurationChanges].map(({ change }) => change.id);
async function applyAll(session) {
  const ids = pending(session);
  session.decide(ids, "approved", ids);
  return session.applyApproved(ids);
}
async function contents(root) {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)).sort();
  return Object.fromEntries(await Promise.all(files.map(async (file) => [path.relative(root, file).replaceAll("\\", "/"), (await fs.readFile(file)).toString("latin1")])));
}
/** Fails renames into the workspace from the given one on. */
function failRenames(context, root, isAllowed) {
  const { rename } = fs;
  let count = 0;
  return context.mock.method(fs, "rename", async (from, to) => {
    if (to.startsWith(root)) {
      count += 1;
      if (!isAllowed(count)) {
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      }
    }
    return rename(from, to);
  });
}

test("only approved changes are written, and the project can be put back exactly", async (context) => {
  const { root, storage, session } = await setUp(context);
  const before = await contents(root);
  const [first, second] = pending(session);
  session.decide([first], "approved");
  session.decide([second], "rejected");
  assert.deepEqual(await contents(root), before, "approving writes nothing");
  await assert.rejects(session.applyApproved([first, second]), /not approved/);
  assert.deepEqual(await contents(root), before);

  const run = await session.applyApproved([first]);
  assert.equal(run.status, "applied");
  assert.deepEqual(await contents(root), { ...before, "src/a.js": before["src/a.js"].replace("util.isBoolean(x)", "typeof x === 'boolean'") });
  assert.deepEqual(session.state.runs.map((item) => item.id), [run.id]);
  assert.ok(!storage.startsWith(root), "the snapshot is outside the project");

  const { restored, conflicts } = await session.rollback(run.id);
  assert.deepEqual([restored, conflicts], [["src/a.js"], []]);
  assert.equal(session.state.runs[0].status, "rolled-back");
  assert.deepEqual(await contents(root), before);
});

test("the plan keeps its source version while a migration is in progress", async (context) => {
  const { root, session } = await setUp(context);
  const [config] = session.state.configurationChanges.map(({ change }) => change.id);
  session.decide([config], "approved");
  const run = await session.applyApproved([config]);
  assert.equal(await fs.readFile(path.join(root, ".nvmrc"), "utf8"), "24\n");
  assert.equal(session.state.source.version.text, "14.21.3");
  assert.equal(session.state.source.origin, "migration");
  assert.equal(session.state.codeChanges.length, 4, "the code changes are still offered");
  session.clearSourceOverride();
  assert.equal(session.state.source.origin, "detected");
  assert.equal(session.state.source.version.major, 24);
  await session.rollback(run.id);
  assert.equal(session.state.source.version.text, "14.21.3");
});

test("single files can be rolled back", async (context) => {
  const { root, session } = await setUp(context);
  const before = await contents(root);
  const run = await applyAll(session);
  assert.equal(run.files.length, 4);
  await session.rollback(run.id, ["src/b.js"]);
  const after = await contents(root);
  assert.equal(after["src/b.js"], before["src/b.js"]);
  assert.notEqual(after["src/a.js"], before["src/a.js"]);
  assert.equal(session.state.runs[0].status, "applied");
  await session.rollback(run.id);
  assert.deepEqual(await contents(root), before);
  await assert.rejects(session.rollback(run.id, ["src/other.js"]), /not part of this migration/);
});

test("a rollback never overwrites later edits", async (context) => {
  const { root, session } = await setUp(context);
  const before = await contents(root);
  const run = await applyAll(session);
  await fs.appendFile(path.join(root, "src/a.js"), "// my work\n");
  await fs.rm(path.join(root, "src/b.js"));
  const edited = (await contents(root))["src/a.js"];
  const expected = await session.findRollbackConflicts(run.id);
  assert.deepEqual(expected.map((item) => item.path), ["src/a.js", "src/b.js"]);
  const { conflicts, restored } = await session.rollback(run.id);
  assert.deepEqual(conflicts, expected);
  assert.match(conflicts[0].reason, /edited after the migration/);
  assert.deepEqual(restored, [".nvmrc", "src/c.js"]);
  const after = await contents(root);
  assert.equal(after["src/a.js"], edited);
  assert.equal(after["src/b.js"], undefined);
  assert.equal(after["src/c.js"], before["src/c.js"]);
  const { original, proposed } = await session.compareWithSnapshot(run.id, "src/a.js");
  assert.deepEqual([original, proposed], [before["src/a.js"], edited]);
});

test("migrations of the same file are rolled back in order", async (context) => {
  const { root, session } = await setUp(context);
  const before = await contents(root);
  const runs = [];
  for (let index = 0; index < 2; index += 1) {
    const { id } = session.state.codeChanges.find(({ change }) => change.file === "src/a.js").change;
    session.decide([id], "approved");
    runs.push(await session.applyApproved([id]));
  }
  const refused = await session.rollback(runs[0].id);
  assert.match(refused.conflicts[0].reason, /later migration/);
  await session.rollback(runs[1].id);
  await session.rollback(runs[0].id);
  assert.deepEqual(await contents(root), before);
});

test("the whole history can be cleared at once, but an interrupted migration stays", async (context) => {
  const { root, storage, session } = await setUp(context);
  const first = session.state.codeChanges.find(({ change }) => change.file === "src/a.js").change.id;
  session.decide([first], "approved");
  await session.applyApproved([first]);
  const mock = failRenames(context, root, (count) => count < 3);
  const interrupted = await applyAll(session);
  mock.mock.restore();
  assert.equal(interrupted.status, "applying");
  const changed = await contents(root);
  assert.deepEqual(await session.clearHistory(), { deleted: 1, kept: 1 });
  assert.deepEqual(session.state.runs.map(({ id }) => id), [interrupted.id]);
  assert.deepEqual(await contents(root), changed, "clearing the history does not touch the project");
  await session.rollback(interrupted.id);
  assert.deepEqual(await session.clearHistory(), { deleted: 1, kept: 0 });
  assert.deepEqual(session.state.runs, []);
  const left = (await fs.readdir(storage, { recursive: true })).filter((name) => /\.original$|run\.json$/.test(name));
  assert.deepEqual(left, [], "the saved originals are gone too");
});

test("nothing is written when one file changed since the analysis", async (context) => {
  const { root, session } = await setUp(context);
  await fs.appendFile(path.join(root, "src/c.js"), "// edited\n");
  const before = await contents(root);
  await assert.rejects(applyAll(session), /src\/c\.js has changed since the analysis/);
  assert.deepEqual(await contents(root), before);
  assert.deepEqual(session.state.runs, []);
});

test("a failed write puts every file back", async (context) => {
  const { root, session } = await setUp(context);
  const before = await contents(root);
  const mock = failRenames(context, root, (count) => count !== 3);
  const run = await applyAll(session);
  mock.mock.restore();
  assert.equal(run.status, "failed");
  assert.match(run.events.map((event) => event.message).join("\n"), /Stopped: The file system reported ENOSPC/);
  assert.deepEqual(await contents(root), before, "including no temporary files");
  assert.equal(session.state.source.origin, "detected");
  assert.ok(pending(session).length > 0);
});

test("if files cannot be put back, the run counts as interrupted and can be recovered", async (context) => {
  const { root, session } = await setUp(context);
  const before = await contents(root);
  const mock = failRenames(context, root, (count) => count < 3);
  const run = await applyAll(session);
  mock.mock.restore();
  assert.equal(run.status, "applying");
  assert.match(JSON.stringify(buildTree(session.state)), /interrupted/);
  await assert.rejects(applyAll(session), /interrupted\. Recover it first/);
  await session.rollback(run.id);
  assert.deepEqual(await contents(root), before);
  assert.equal(session.state.runs[0].status, "rolled-back");
});

test("a crash while writing is detected in the next session and can be undone or kept", async (context) => {
  for (const decision of ["undo", "keep"]) {
    const root = await temporaryWorkspace(context, PROJECT);
    const storage = await temporaryWorkspace(context, {});
    const before = await contents(root);
    const script = `
      const fs = require("node:fs/promises");
      const { createSession } = require(${JSON.stringify(path.join(__dirname, "../helpers.cjs"))});
      const [root, storage] = process.argv.slice(1);
      const { rename } = fs;
      let count = 0;
      fs.rename = async (from, to) => {
        if (to.startsWith(root) && (count += 1) === 3) process.exit(99);
        return rename(from, to);
      };
      (async () => {
        const { session } = await createSession({ storage });
        await session.analyze(root);
        session.setTarget("24");
        const ids = [...session.state.codeChanges, ...session.state.configurationChanges].map(({ change }) => change.id);
        session.decide(ids, "approved", ids);
        await session.applyApproved(ids);
      })();`;
    assert.equal(spawnSync(process.execPath, ["-e", script, root, storage]).status, 99);
    const crashed = await contents(root);
    assert.equal(Object.keys(crashed).length, Object.keys(before).length + 1, "the crash left a temporary file");
    assert.notEqual(crashed["src/a.js"], before["src/a.js"]);
    assert.equal(crashed["src/c.js"], before["src/c.js"]);

    const { session } = await createSession({ storage });
    await session.analyze(root);
    const [run] = session.state.runs;
    assert.equal(run.status, "applying");
    if (decision === "keep") {
      assert.equal((await session.keepInterrupted(run.id)).status, "applied");
      assert.deepEqual((await contents(root))["src/a.js"], crashed["src/a.js"]);
      await assert.rejects(session.keepInterrupted(run.id), /not interrupted/);
    }
    await session.rollback(run.id);
    assert.deepEqual(await contents(root), before, "including no temporary files");
  }
});

test("encoding, byte order mark and permissions survive, and unknown encodings are refused", async (context) => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("14.21.3\r\n", "utf16le")]);
  const { root, session } = await setUp(context, {
    "package.json": "{}",
    ".nvmrc": utf16,
    "src/a.js": "﻿// Grüße\nrequire('util').isBoolean(x);\n",
  });
  await fs.chmod(path.join(root, "src/a.js"), 0o755);
  const { mode } = await fs.stat(path.join(root, "src/a.js"));
  const run = await applyAll(session);
  assert.equal((await fs.readFile(path.join(root, "src/a.js"))).toString(), "﻿// Grüße\ntypeof x === 'boolean';\n");
  assert.equal((await fs.stat(path.join(root, "src/a.js"))).mode, mode);
  assert.deepEqual(await fs.readFile(path.join(root, ".nvmrc")), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("24\r\n", "utf16le")]));
  await session.rollback(run.id);
  assert.deepEqual(await fs.readFile(path.join(root, ".nvmrc")), utf16);

  const latin1 = Buffer.from("// Gr\xfc\xdfe\nrequire('util').isBoolean(x);\n", "latin1");
  const other = await setUp(context, { ...PROJECT, "src/b.js": latin1 });
  const before = await contents(other.root);
  await assert.rejects(applyAll(other.session), /src\/b\.js is not encoded as UTF-8/);
  assert.deepEqual(await contents(other.root), before);
});

test("the writer stays in the workspace, away from secrets and links, and checks the content", async (context) => {
  const outside = await temporaryWorkspace(context, { "x.js": "outside" });
  const root = await temporaryWorkspace(context, { ".env": "A=1", "a.js": "a" });
  await fs.symlink(outside, path.join(root, "linked"), "junction");
  const writer = new WorkspaceWriter(await WorkspaceReader.open(root));
  const replace = (file, text) => writer.replace(file, hashBytes(Buffer.from(text)), Buffer.from("new"));
  await assert.rejects(replace("../x.js", "outside"), { code: "outside-workspace" });
  await assert.rejects(replace("linked/x.js", "outside"), { code: "outside-workspace" });
  await assert.rejects(replace(".env", "A=1"), { code: "secret-file" });
  await assert.rejects(replace("missing.js", ""), { code: "unreadable" });
  await assert.rejects(replace("a.js", "b"), { name: "FileChangedError" });
  assert.equal(await fs.readFile(path.join(outside, "x.js"), "utf8"), "outside");
  assert.equal(await fs.readFile(path.join(root, "a.js"), "utf8"), "a");
});

test("damaged history is reported, and a damaged snapshot is never restored", async (context) => {
  const { root, storage, session, logs } = await setUp(context);
  const run = await applyAll(session);
  const migrated = await contents(root);
  const [workspaceDirectory] = await fs.readdir(storage);
  const directory = path.join(storage, workspaceDirectory, run.id);
  for (const name of (await fs.readdir(directory)).filter((item) => item.endsWith(".original"))) {
    await fs.writeFile(path.join(directory, name), "damaged");
  }
  const { conflicts } = await session.rollback(run.id);
  assert.equal(conflicts.length, 4);
  assert.match(conflicts[0].reason, /damaged/);
  assert.deepEqual(await contents(root), migrated);

  await fs.writeFile(path.join(directory, "run.json"), '{"id": "x"}');
  await session.analyze(root);
  assert.deepEqual(session.state.runs, []);
  assert.ok(logs.some((entry) => entry.level === "error" && /record was not usable/.test(entry.message)));
});

test("a sequential plan applies one stage at a time", async (context) => {
  const { root, session } = await setUp(context);
  session.setStrategy("sequential");
  const [config] = session.state.configurationChanges;
  // Node.js 16 and 20 need no fix in this project, so the plan does not stop there.
  assert.deepEqual(session.state.planning.plans.sequential.stages.map(({ to }) => to.text), ["18", "22", "24"]);
  assert.match(config.change.title, /to 18/);
  const waiting = session.state.codeChanges.filter((item) => item.waitsForStage !== undefined);
  assert.ok(waiting.every((item) => !item.worksOnSource));
  session.decide([config.change.id], "approved");
  const run = await session.applyApproved([config.change.id]);
  assert.equal(run.target, "18", "the history names the stage, not the final target");
  assert.match(await fs.readFile(path.join(root, ".nvmrc"), "utf8"), /^18/);
  assert.deepEqual(session.state.configurationChanges, [], "the next stage starts when this one is finished");
  session.clearSourceOverride();
  assert.equal(session.state.source.version.major, 18);
  assert.match(session.state.configurationChanges[0].change.title, /to 22/);
});

test("history, log and reports hold no source text", async (context) => {
  const { storage, session, logs } = await setUp(context, {
    ...PROJECT,
    "src/a.js": "const util = require('util');\nutil.isBoolean('do-not-leak');\n",
  });
  const run = await applyAll(session);
  const [workspaceDirectory] = await fs.readdir(storage);
  const record = await fs.readFile(path.join(storage, workspaceDirectory, run.id, "run.json"), "utf8");
  for (const output of [record, JSON.stringify(logs), JSON.stringify(buildTree(session.state)), renderMigrationPlan(session.state)]) {
    assert.doesNotMatch(output, /do-not-leak/);
  }
});
