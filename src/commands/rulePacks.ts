import * as vscode from "vscode";
import type { KnowledgeBase, PackImport } from "../rules/imported/KnowledgeBase";
import { RULE_PACK_EXTENSIONS } from "../rules/imported/KnowledgeBase";

export interface RuleUser {
  /** Throws while the rules must not change. */
  requireIdle(): void;
  /** Uses the changed rules and repeats the analysis, if there was one. */
  useChangedRules(): Promise<void>;
}

/** `input` can be a list of file paths instead of the dialog. The confirmation always appears. */
export async function importRulePacks(
  knowledge: KnowledgeBase,
  user: RuleUser,
  input: unknown,
): Promise<void> {
  const files =
    Array.isArray(input) && input.every((item): item is string => typeof item === "string")
      ? input
      : (
          await vscode.window.showOpenDialog({
            title: "Import Rule Packs",
            openLabel: "Check",
            canSelectMany: true,
            filters: { "Rule packs": [...RULE_PACK_EXTENSIONS] },
          })
        )?.map((uri) => uri.fsPath);
  if (!files) {
    return;
  }
  await attempt("The rule packs were not imported.", async () => {
    const selection = await knowledge.inspect(files);
    const choice = await vscode.window.showInformationMessage(
      `Import ${selection.packs.length} rule ${selection.packs.length === 1 ? "pack" : "packs"}?`,
      { modal: true, detail: describe(selection) },
      "Import",
    );
    if (choice === "Import") {
      user.requireIdle();
      await knowledge.install(selection);
      await user.useChangedRules();
      void vscode.window.showInformationMessage("The rules are active in every project.");
    }
  });
}

export async function removeRulePack(knowledge: KnowledgeBase, user: RuleUser, input: unknown): Promise<void> {
  if (knowledge.imported.length === 0) {
    void vscode.window.showInformationMessage("No rule pack was imported.");
    return;
  }
  const id =
    typeof input === "string"
      ? input
      : (
          await vscode.window.showQuickPick(
            knowledge.imported.map(({ pack, fileName, importedAt }) => ({
              label: pack.title,
              description: pack.id,
              detail: `${pack.rules.length} rules from ${fileName}, imported ${new Date(importedAt).toLocaleString()}`,
              id: pack.id,
            })),
            { title: "Remove Rule Pack", placeHolder: "The original file is not deleted" },
          )
        )?.id;
  if (id !== undefined) {
    await attempt("The rule pack was not removed.", async () => {
      user.requireIdle();
      await knowledge.remove(id);
      await user.useChangedRules();
    });
  }
}

function describe({ packs, replaces, evidence }: PackImport): string {
  const { fixes, examples, unchanged, contextChecks } = evidence;
  return [
    ...packs.map(
      ({ pack, fileName }) =>
        `${pack.title} (${pack.id}): ${pack.rules.length} rules from ${fileName}${replaces.includes(pack.id) ? ". Replaces the imported version" : ""}`,
    ),
    "",
    ...(fixes === 0
      ? []
      : [
          `Tested: ${fixes} automatic ${fixes === 1 ? "fix" : "fixes"} gave the expected code for ${examples} ${examples === 1 ? "example" : "examples"}, ` +
            `left ${unchanged} pieces of similar code alone and passed ${contextChecks} context checks, in which the same text is not the Node.js API.`,
          "",
        ]),
    "CIMP reads rule packs as data and does not run them. Their rules can propose changes to your code, which you review like all others. CIMP keeps a copy of the files.",
  ].join("\n");
}

async function attempt(failure: string, operation: () => Promise<void>): Promise<void> {
  try {
    await operation();
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    void vscode.window.showErrorMessage(`${failure} ${error.message}`);
  }
}
