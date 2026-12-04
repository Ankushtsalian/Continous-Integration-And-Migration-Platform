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
  await vscode.commands.executeCommand("cimp.overrideSourceVersion", "24");
  assert.equal(api.getState().target.direction, "downgrade");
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
