// Runs inside a real VS Code extension host. See scripts/run-vscode-smoke.mjs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");
const packageJson = require("../../package.json");

exports.run = async () => {
  const extension = vscode.extensions.getExtension("cimp.cimp");
  assert.ok(extension, "the extension is installed");
  const api = await extension.activate();

  const commands = new Set(await vscode.commands.getCommands(true));
  for (const { command } of packageJson.contributes.commands) {
    assert.ok(commands.has(command), `${command} is registered`);
  }

  // The page is opened first, so it receives every state that follows.
  await vscode.commands.executeCommand("cimp.openDashboard");
  const isDashboard = (tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith("cimp.dashboard");
  const isOpen = () => vscode.window.tabGroups.all.some((group) => group.tabs.some(isDashboard));
  for (let attempt = 0; attempt < 50 && !isOpen(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(isOpen(), "the dashboard is open");

  // Focusing the view fails if the activity bar container or view is misdeclared.
  await vscode.commands.executeCommand("cimp.projectAnalysis.focus");
  await vscode.commands.executeCommand("cimp.analyzeWorkspace");
  assert.equal(api.getState().source.version.text, "14.21.3");

  await vscode.commands.executeCommand("cimp.selectTargetVersion", "22.15.0");
  assert.equal(api.getState().target.direction, "upgrade");
  assert.equal(api.getState().planning.selected, "direct");
  await vscode.commands.executeCommand("cimp.selectMigrationStrategy", "sequential");
  assert.equal(api.getState().planning.selected, "sequential");
  assert.equal(api.getState().planning.plans.sequential.stages.length, 4);
  await vscode.commands.executeCommand("cimp.selectMigrationScope", ["runtime", "dependencies"]);
  assert.deepEqual(api.getState().planning.plans.sequential.scope, ["runtime", "dependencies"]);

  const open = (name) => vscode.workspace.openTextDocument(vscode.Uri.parse(`cimp-report:/${name}.md`));
  assert.match((await open("CIMP-Migration-Plan")).getText(), /Stage 4: Node\.js 20 to 22\.15\.0/);
  assert.match((await open("CIMP-Plan-Comparison")).getText(), /14\.21\.3 → 16 → 18 → 20 → 22\.15\.0/);
  await vscode.commands.executeCommand("cimp.showMigrationPlan");
  await vscode.commands.executeCommand("cimp.comparePlans");

  // A scan of one path, from a typed path and from the Explorer.
  const folder = vscode.workspace.workspaceFolders[0].uri;
  const scanned = await vscode.commands.executeCommand("cimp.scanPath", "src");
  assert.equal(scanned.path, "src");
  assert.ok(scanned.files.includes("src/legacy.js"));
  assert.equal((await vscode.commands.executeCommand("cimp.scanPath", vscode.Uri.joinPath(folder, "src/legacy.js"))).path, "src/legacy.js");
  assert.equal((await vscode.commands.executeCommand("cimp.scanPath", vscode.Uri.joinPath(folder, "src/legacy.js").fsPath)).path, "src/legacy.js");
  assert.equal(await vscode.commands.executeCommand("cimp.scanPath", path.join(folder.fsPath, "..", "other.js")), undefined);

  // Code changes: preview, decide, and leave the file alone.
  await vscode.commands.executeCommand("cimp.selectMigrationScope", ["runtime", "configuration", "dependencies"]);
  await vscode.commands.executeCommand("cimp.selectTargetVersion", "24.0.0");
  const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, "src/legacy.js");
  const readFile = async () => Buffer.from(await vscode.workspace.fs.readFile(file)).toString();
  const before = await readFile();
  const decisions = () => api.getState().codeChanges.map((item) => item.decision);
  assert.deepEqual(decisions(), ["pending", "pending"]);
  const [first, second] = api.getState().codeChanges.map(({ change }) => ({ changeIds: [change.id] }));
  await vscode.commands.executeCommand("cimp.previewChange", first);
  const diff = vscode.window.tabGroups.activeTabGroup.activeTab.input;
  assert.ok(diff instanceof vscode.TabInputTextDiff, "a diff editor is open");
  const original = await vscode.workspace.openTextDocument(diff.original);
  const proposed = await vscode.workspace.openTextDocument(diff.modified);
  assert.match(original.getText(), /util\.isBoolean\(value\)/);
  assert.match(proposed.getText(), /typeof value === 'boolean'/);
  assert.match(proposed.getText(), /util\.isNullOrUndefined\(value\)/);
  assert.equal(proposed.languageId, "javascript");
  // The diff editor's title buttons pass its document.
  await vscode.commands.executeCommand("cimp.approveChange", diff.modified);
  await vscode.commands.executeCommand("cimp.rejectChange", second);
  assert.deepEqual(decisions(), ["approved", "rejected"]);
  await vscode.commands.executeCommand("cimp.previewApprovedChanges");
  await vscode.commands.executeCommand("cimp.resetChange", first);
  assert.deepEqual(decisions(), ["pending", "rejected"]);
  assert.equal(await readFile(), before);

  // Like IntelliSense: outdated code is marked while typing, and a Quick Fix changes the open editor.
  const opened = await vscode.workspace.openTextDocument(file);
  const typing = await vscode.window.showTextDocument(opened);
  await typing.edit((edit) => edit.insert(new vscode.Position(opened.lineCount, 0), "\nrequire('util').isString(value);\n"));
  const marks = () => vscode.languages.getDiagnostics(file).filter((item) => item.source === "CIMP");
  for (let attempt = 0; attempt < 100 && marks().length < 3; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(marks().length, 3, "the two saved places and the one that was just typed");
  const typed = marks().at(-1);
  assert.equal(opened.getText(typed.range), "require");
  const actionsAt = (range, kind) => vscode.commands.executeCommand("vscode.executeCodeActionProvider", file, range, kind);
  const fixes = (await actionsAt(typed.range)).filter((item) => item.title.startsWith("CIMP"));
  assert.deepEqual(fixes.map((item) => item.title), ["CIMP: Replace util.isString()", "CIMP: Update all 3 outdated places in this file"]);
  await vscode.workspace.applyEdit(fixes[0].edit);
  assert.match(opened.getText(), /typeof value === 'string'/);
  const everything = new vscode.Range(0, 0, opened.lineCount, 0);
  const onSave = await actionsAt(everything, "source.fixAll.cimp");
  assert.equal(onSave.length, 1);
  await vscode.workspace.applyEdit(onSave[0].edit);
  assert.doesNotMatch(opened.getText(), /util\.is/);
  assert.equal(await readFile(), before, "the file changes only when the developer saves it");
  await vscode.commands.executeCommand("workbench.action.files.revert");

  // Apply, validate, compare and roll back. The test answers the dialogs.
  const { showInformationMessage, showWarningMessage } = vscode.window;
  const questions = [];
  let answer;
  vscode.window.showWarningMessage = async (message) => (questions.push(message), answer);
  vscode.window.showInformationMessage = async (message) => void questions.push(message);
  try {
    // Claude Code is not installed in this profile, so the command waits in a terminal.
    // The work for Claude lives in the team folder, and not in the project.
    const team = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "cimp-team-"));
    await vscode.commands.executeCommand("cimp.selectTeamRulesFolder", team);
    await vscode.commands.executeCommand("cimp.refreshAnalysis");
    // One list for each version pair, such as tasks-14.21.3-to-22.15.0.md.
    const taskFile = vscode.Uri.file(require("node:path").join(api.getState().handoverFolder, "tasks.md"));
    const readTasks = async () => {
      const folder = api.getState().handoverFolder;
      const name = (require("node:fs").existsSync(folder) ? require("node:fs").readdirSync(folder) : []).find((item) => /^tasks-[\d.]+-to-[\d.]+\.md$/.test(item));
      if (name === undefined) {
        throw new Error("no task list");
      }
      return require("node:fs").readFileSync(require("node:path").join(folder, name), "utf8");
    };

    // A file that nobody handed over waits for a review, also when the message is never answered.
    const { findings } = api.getState().planning.plans.direct.stages[0];
    const rules = findings.filter((item) => item.rule.detection.kind === "source-code" && item.status === "not-checked").map((item) => item.rule.id);
    const learned = vscode.Uri.joinPath(taskFile, "..", "learned.json");
    const writeDown = (count) =>
      vscode.workspace.fs.writeFile(learned, Buffer.from(JSON.stringify(rules.slice(0, count).map((rule, index) => ({ rule, solution: `Smoke solution ${index + 1}.` })))));
    const knows = (index) => JSON.stringify(api.getState()?.planning ?? "").includes(`Smoke solution ${index}.`);
    const until = async (condition) => {
      for (let attempt = 0; attempt < 100 && !condition(); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(condition(), questions.join(" | "));
    };
    vscode.window.showInformationMessage = (message, options) => {
      questions.push(message);
      return options?.modal ? Promise.resolve("Save") : new Promise(() => undefined);
    };
    await writeDown(1);
    await until(() => questions.some((text) => /Claude wrote down 1 fix /.test(text)));
    assert.ok(!knows(1));
    await vscode.commands.executeCommand("cimp.saveLearnedFixes");
    await until(() => knows(1));
    vscode.window.showInformationMessage = async (message) => void questions.push(message);
    await vscode.commands.executeCommand("cimp.saveLearnedFixes");
    assert.match(questions.at(-1), /already knows/);
    questions.length = 0;

    await vscode.commands.executeCommand("cimp.fixWithClaude");
    assert.match(questions[0], /CIMP can fix 4 places itself first/);
    await assert.rejects(readTasks(), "a dismissed dialog writes nothing");
    vscode.window.showInformationMessage = async (message, options, ...items) => {
      questions.push(message);
      return items.find((item) => ["Continue", "Continue with Claude"].includes(item));
    };
    await vscode.commands.executeCommand("cimp.fixWithClaude");
    assert.match(questions.at(-1), /Press Enter in the terminal/);
    assert.match(await readTasks(), /^- \[ \] T1 /m);
    assert.ok(vscode.window.terminals.some(({ name }) => name === "CIMP: Claude"));
    // A scanned path gets its own list, or the message that nothing is open there.
    await vscode.commands.executeCommand("cimp.fixWithClaude", { path: "src/legacy.js" });
    assert.match(questions.at(-1), /nothing open for Claude in src\/legacy\.js/);
    // After a handover, fixes are saved without a question.
    questions.length = 0;
    await writeDown(2);
    await until(() => knows(2));
    await until(() => questions.length > 0);
    assert.deepEqual(questions.filter((text) => !/^CIMP saved 1 fix from Claude/.test(text)), []);
    assert.match(questions.find((text) => /^CIMP saved/.test(text)), /in the team folder/);
    const shared = require("node:fs").readdirSync(team).filter((name) => name.startsWith("learned_"));
    assert.equal(shared.length, 2, "both saved fixes are in the team folder for everyone");
    assert.ok(!require("node:fs").existsSync(require("node:path").join(vscode.workspace.workspaceFolders[0].uri.fsPath, ".cimp")), "nothing in the project");

    // Fixes that were removed come back after the next handover, also when Claude leaves learned.json as it is.
    const fsSync = require("node:fs");
    for (const name of shared) {
      const { id } = JSON.parse(fsSync.readFileSync(require("node:path").join(team, name), "utf8"));
      await vscode.commands.executeCommand("cimp.removeRulePack", id);
      fsSync.rmSync(require("node:path").join(team, name));
    }
    await until(() => !knows(1) && !knows(2));
    vscode.window.showInformationMessage = async (message, options, ...items) => {
      questions.push(message);
      return [options, ...items].find((item) => ["Continue", "Continue with Claude"].includes(item));
    };
    await vscode.commands.executeCommand("cimp.fixWithClaude");
    await vscode.commands.executeCommand("cimp.refreshAnalysis");
    await until(() => knows(1) && knows(2));
    await until(() => fsSync.readdirSync(team).filter((name) => name.startsWith("learned_")).length === 2);
    vscode.window.showInformationMessage = async (message) => void questions.push(message);

    // Whatever changes after the handover can be reviewed and taken back.
    const handover = () => api.getState().runs.find((item) => item.author === "claude");
    assert.equal(handover().status, "open");
    await vscode.workspace.fs.writeFile(file, Buffer.from(`${before}// by Claude
`));
    questions.length = 0;
    answer = "Roll Back";
    vscode.window.showInformationMessage = async (message, ...items) => (questions.push(message), items.find((item) => item === "Roll Back"));
    await vscode.commands.executeCommand("cimp.reviewClaudeChanges");
    assert.match(questions[0], /1 files changed and 0 are new since the handover/);
    assert.match(questions[1], /Restore 1 files to their content before the handover to Claude\?/);
    assert.equal(await readFile(), before);
    assert.equal(handover().status, "rolled-back");
    answer = "Delete";
    await vscode.commands.executeCommand("cimp.deleteMigration", { runId: handover().id });
    answer = undefined;
    vscode.window.showInformationMessage = async (message) => void questions.push(message);
    questions.length = 0;

    // The check before the migration asks for nothing if it gets the ids.
    await vscode.commands.executeCommand("cimp.checkBeforeMigration", []);
    assert.deepEqual(api.getState().baseline.results, []);

    await vscode.commands.executeCommand("cimp.approveChange", first);
    await vscode.commands.executeCommand("cimp.applyApprovedChanges");
    assert.match(questions[0], /Apply 1 approved changes to 1 files\?/);
    assert.equal(await readFile(), before, "a dismissed dialog applies nothing");

    const document = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(document);
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), "// unsaved\n"));
    answer = "Apply";
    await vscode.commands.executeCommand("cimp.applyApprovedChanges");
    assert.match(questions.at(-1), /Save or revert/);
    assert.equal(await readFile(), before);
    await vscode.commands.executeCommand("workbench.action.files.revert");

    await vscode.commands.executeCommand("cimp.applyApprovedChanges");
    assert.match(await readFile(), /typeof value === 'boolean'/);
    const [run] = api.getState().runs;
    assert.equal(run.status, "applied");

    await vscode.commands.executeCommand("cimp.validateProject", []);
    const syntax = api.getState().validation.results.find((item) => item.title === "Syntax of source files");
    assert.equal(syntax.status, "passed");
    await vscode.commands.executeCommand("cimp.showValidationReport");

    await vscode.commands.executeCommand("cimp.compareWithSnapshot", { runId: run.id, runFile: "src/legacy.js" });
    const comparison = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.equal(comparison.original.scheme, "cimp-snapshot");
    assert.equal((await vscode.workspace.openTextDocument(comparison.original)).getText(), before);

    answer = "Roll Back";
    await vscode.commands.executeCommand("cimp.rollbackMigration", { runId: run.id });
    assert.equal(await readFile(), before);
    assert.equal(api.getState().runs[0].status, "rolled-back");
    answer = "Delete";
    await vscode.commands.executeCommand("cimp.deleteMigration", { runId: run.id });
    assert.deepEqual(api.getState().runs, []);
    assert.equal(await readFile(), before);

    // Rule packs: a TypeScript file is imported as data, used, and removed.
    const pack = path.join(os.tmpdir(), `cimp-smoke-${process.pid}.ts`);
    const guide = fs.readFileSync(path.join(__dirname, "../fixtures/rule-pack.ts"));
    fs.writeFileSync(pack, guide);
    vscode.window.showInformationMessage = async (message, options) => (questions.push(message), options?.modal ? "Import" : undefined);
    try {
      await vscode.commands.executeCommand("cimp.importRulePacks", [pack]);
    } finally {
      fs.rmSync(pack);
    }
    // Between a change of rules and the next analysis there is no state.
    const hasRule = () => JSON.stringify(api.getState()?.planning ?? null).includes('"acme-client"');
    assert.ok(hasRule(), questions.at(-1));

    // Team rules: the folder and this computer stay the same in both directions, without questions.
    const teamFolder = fs.mkdtempSync(path.join(os.tmpdir(), "cimp-smoke-team-"));
    const { showQuickPick } = vscode.window;
    vscode.window.showInformationMessage = async (message) => void questions.push(message);
    const acmeFile = () => fs.readdirSync(teamFolder).find((name) => name.startsWith("acme-rules"));
    const waitFor = async (condition) => {
      for (let attempt = 0; attempt < 150 && !condition(); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(condition(), questions.join(" | "));
    };
    try {
      await vscode.commands.executeCommand("cimp.selectTeamRulesFolder", teamFolder);
      assert.ok(questions.some((text) => /team folder is ready.*shared/.test(text)), questions.join(" | "));
      assert.ok(acmeFile(), "the pack of this computer is in the folder at once");
      const shared = fs.readFileSync(path.join(teamFolder, acmeFile()), "utf8");

      // Removed here: also removed from the folder.
      await vscode.commands.executeCommand("cimp.removeRulePack", "acme-rules");
      assert.ok(!hasRule());
      await waitFor(() => acmeFile() === undefined);

      // Put into the folder by somebody else: used here.
      fs.writeFileSync(path.join(teamFolder, "from-a-colleague.json"), shared);
      await waitFor(() => hasRule());
      assert.ok(questions.some((text) => /took over rules from your team folder: 1 rule received/.test(text)), questions.join(" | "));
      await vscode.commands.executeCommand("cimp.getTeamRules");
      assert.match(questions.at(-1), /are the same/);
    } finally {
      vscode.window.showQuickPick = showQuickPick;
      fs.rmSync(teamFolder, { recursive: true, force: true });
    }
    await vscode.commands.executeCommand("cimp.removeRulePack", "acme-rules");
    assert.ok(!hasRule());
  } finally {
    Object.assign(vscode.window, { showInformationMessage, showWarningMessage });
  }
  await vscode.commands.executeCommand("cimp.selectTargetVersion", "22.15.0");

  await vscode.commands.executeCommand("cimp.overrideSourceVersion", "24");
  assert.equal(api.getState().target.direction, "downgrade");
  assert.equal(api.getState().planning.status, "unavailable");
  await vscode.commands.executeCommand("cimp.clearSourceOverride");
  assert.equal(api.getState().source.origin, "detected");

  const report = await vscode.workspace.openTextDocument(
    vscode.Uri.parse("cimp-report:/CIMP-Discovery-Report.md"),
  );
  assert.match(report.getText(), /orders-service/);
  assert.match(report.getText(), /22\.15\.0/);
  await vscode.commands.executeCommand("cimp.showDiscoveryReport");

  console.log("CIMP_SMOKE_PASSED");
};
