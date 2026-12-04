import type { ReviewedChange } from "../../models/sourceAnalysis";
import type { TreeNode } from "./treeNode";

const DECISION_ICONS = { pending: "circle-outline", approved: "pass", rejected: "circle-slash" } as const;

/** Automatic changes by file. Selecting one opens its before and after view. */
export function changeNodes(label: string, changes: readonly ReviewedChange[]): TreeNode[] {
  if (changes.length === 0) {
    return [];
  }
  const files = new Map<string, ReviewedChange[]>();
  for (const item of changes) {
    files.set(item.change.file, [...(files.get(item.change.file) ?? []), item]);
  }
  const count = (decision: ReviewedChange["decision"]): number =>
    changes.filter((item) => item.decision === decision).length;
  return [
    {
      label,
      description: `${count("pending")} to review, ${count("approved")} approved, ${count("rejected")} rejected`,
      tooltip: "Approving records your decision. Files change only when you apply the approved changes.",
      icon: "diff",
      contextValue: "cimp.changes",
      expanded: true,
      children: [...files].map(([file, items]) => ({
        label: file,
        description: String(items.length),
        icon: "file-code",
        contextValue: "cimp.change.file",
        changeIds: items.map(({ change }) => change.id),
        children: items.map(changeNode),
      })),
    },
  ];
}

function changeNode({ change, decision, worksOnSource, waitsForStage, reasons }: ReviewedChange): TreeNode {
  return {
    label: change.title,
    description: `line ${change.line}, ${change.risk} risk${decision === "pending" ? "" : `, ${decision}`}`,
    tooltip: [
      change.title,
      change.note,
      reasons.length > 0 ? `Confidence: ${change.confidence}. ${reasons.join(". ")}.` : undefined,
      waitsForStage === undefined ? undefined : `Belongs to stage ${waitsForStage}. It can be applied when you get there.`,
      worksOnSource
        ? "Also works on your current Node.js version, so you can make this change before the upgrade."
        : "Needs the new Node.js version. Make this change together with the upgrade.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    icon: DECISION_ICONS[decision],
    contextValue: `cimp.change.${decision}`,
    command: "cimp.previewChange",
    changeIds: [change.id],
  };
}
