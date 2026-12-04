/** Plain description of the sidebar, so its content can be tested without VS Code. */
export interface TreeNode {
  readonly label: string;
  readonly description?: string;
  readonly tooltip?: string;
  readonly icon?: string;
  readonly contextValue?: string;
  readonly command?: string;
  /** Code changes that the node's commands act on. */
  readonly changeIds?: readonly string[];
  /** Migration run, and file in it, that the node's commands act on. */
  readonly runId?: string;
  readonly runFile?: string;
  /** Workspace-relative file to open on click. */
  readonly file?: { readonly path: string; readonly line?: number };
  readonly expanded?: boolean;
  readonly children?: readonly TreeNode[];
}
