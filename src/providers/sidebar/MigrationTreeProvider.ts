import * as vscode from "vscode";
import type { MigrationSession } from "../../core/migration-orchestrator/MigrationSession";
import { buildTree } from "./treeModel";
import type { TreeNode } from "./treeNode";

/** Maps the plain tree model onto VS Code tree items. */
export class MigrationTreeProvider implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private readonly subscription: vscode.Disposable;
  public readonly onDidChangeTreeData = this.changeEmitter.event;

  public constructor(private readonly session: MigrationSession) {
    this.subscription = session.onDidChange(() => this.changeEmitter.fire());
  }

  public getChildren(node?: TreeNode): TreeNode[] {
    if (node) {
      return [...(node.children ?? [])];
    }
    // An empty list makes VS Code show the welcome content from package.json.
    return this.session.state ? buildTree(this.session.state) : [];
  }

  public getTreeItem(node: TreeNode): vscode.TreeItem {
    const { Collapsed, Expanded, None } = vscode.TreeItemCollapsibleState;
    const item = new vscode.TreeItem(node.label, node.children ? (node.expanded ? Expanded : Collapsed) : None);
    item.description = node.description;
    item.tooltip = node.tooltip;
    item.contextValue = node.contextValue;
    if (node.icon) {
      item.iconPath = new vscode.ThemeIcon(node.icon);
    }
    const root = this.session.state?.workspaceRoot;
    if (node.file && root !== undefined) {
      const line = (node.file.line ?? 1) - 1;
      item.command = {
        command: "vscode.open",
        title: "Open File",
        arguments: [
          vscode.Uri.joinPath(vscode.Uri.file(root), node.file.path),
          { selection: new vscode.Range(line, 0, line, 0), preview: true },
        ],
      };
    } else if (node.command) {
      item.command = { command: node.command, title: node.label, ...(node.changeIds ?? node.runId ? { arguments: [node] } : {}) };
    }
    return item;
  }

  public dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}
