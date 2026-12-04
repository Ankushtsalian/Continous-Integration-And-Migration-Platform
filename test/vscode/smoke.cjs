// Runs inside a real VS Code extension host. See scripts/run-vscode-smoke.mjs.
const assert = require("node:assert/strict");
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
