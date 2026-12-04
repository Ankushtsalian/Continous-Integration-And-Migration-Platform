import * as vscode from "vscode";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import type { TargetAssessor, VersionInputResult } from "../core/version-management/TargetAssessor";
import { buildSourceChoices, buildTargetChoices, type VersionChoice } from "../providers/versionChoices";

interface VersionItem extends vscode.QuickPickItem {
  readonly version?: string;
}

/** `input` lets other extensions and keybindings set the version without the picker. */
export async function selectTargetVersion(
  session: MigrationSession,
  assessor: TargetAssessor,
  input: unknown,
): Promise<void> {
  if (!session.state) {
    await offerAnalysis();
    return;
  }
  const value =
    typeof input === "string"
      ? input
      : await pickVersion(
          "Target Node.js Version",
          "Choose a release line or type any version, such as 22.15.0",
          buildTargetChoices(session.state, assessor),
          assessor,
        );
  if (value !== undefined) {
    report(session.setTarget(value));
  }
}

export async function overrideSourceVersion(
  session: MigrationSession,
  assessor: TargetAssessor,
  input: unknown,
): Promise<void> {
  if (!session.state) {
    await offerAnalysis();
    return;
  }
  const value =
    typeof input === "string"
      ? input
      : await pickVersion(
          "Source Node.js Version",
          "Choose a version or type the one this project uses, such as 14.21.3",
          buildSourceChoices(session.state),
          assessor,
        );
  if (value !== undefined) {
    report(session.setSourceOverride(value));
  }
}

async function offerAnalysis(): Promise<void> {
  const choice = await vscode.window.showInformationMessage(
    "Analyze the workspace before choosing versions.",
    "Analyze Workspace",
  );
  if (choice) {
    await vscode.commands.executeCommand("cimp.analyzeWorkspace");
  }
}

function report(result: VersionInputResult): void {
  if (!result.ok) {
    void vscode.window.showErrorMessage(result.reason);
  }
}

/** A list of suggestions that also accepts any typed version. */
function pickVersion(
  title: string,
  placeholder: string,
  choices: readonly VersionChoice[],
  assessor: TargetAssessor,
): Promise<string | undefined> {
  const suggestions: VersionItem[] = choices.map(({ version, description, detail }) => ({
    label: `Node.js ${version}`,
    description,
    ...(detail === undefined ? {} : { detail }),
    version,
  }));

  return new Promise((resolve) => {
    const picker = vscode.window.createQuickPick<VersionItem>();
    picker.title = title;
    picker.placeholder = placeholder;
    picker.matchOnDescription = true;
    picker.items = suggestions;

    picker.onDidChangeValue((value) => {
      const text = value.trim();
      if (text === "" || choices.some((choice) => choice.version === text)) {
        picker.items = suggestions;
        return;
      }
      const result = assessor.parseInput(text);
      const typed: VersionItem = result.ok
        ? { label: `Use Node.js ${result.version.text}`, alwaysShow: true, version: result.version.text }
        : { label: "Not a usable version", description: result.reason, alwaysShow: true };
      picker.items = [typed, ...suggestions];
    });
    picker.onDidAccept(() => {
      const version = picker.selectedItems[0]?.version;
      if (version !== undefined) {
        resolve(version);
        picker.hide();
      }
    });
    picker.onDidHide(() => {
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}
