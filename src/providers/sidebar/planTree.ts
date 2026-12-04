import type { Finding, MigrationPlan, MigrationStage, PlanningState } from "../../models/migrationPlan";
import type { TreeNode } from "./treeNode";

const SEVERITY_ICONS = { breaking: "error", warning: "warning", info: "info" } as const;

/** The plan part of the sidebar. Details are in the plan report, which every finding opens. */
export function planNode(planning: PlanningState): TreeNode {
  if (planning.status === "unavailable") {
    return { label: "Plan: not available", description: planning.reason, tooltip: planning.reason, icon: "list-ordered" };
  }
  const plan = planning.plans[planning.selected];
  return {
    label: `Plan: ${plan.strategy}`,
    description: `${plan.risk} risk, ${plan.summary.openBreaking} open breaking changes`,
    tooltip: plan.risks.join("\n"),
    icon: "list-ordered",
    contextValue: "cimp.plan",
    expanded: true,
    children: [
      { label: "Open the full plan", icon: "book", command: "cimp.showMigrationPlan" },
      ...(plan.stages.length > 1
        ? plan.stages.map((stage, index) => ({
            label: `Stage ${index + 1}: ${stage.from.text} → ${stage.to.text}`,
            description: stage.lifecycle,
            icon: "milestone",
            children: stageNodes(stage),
          }))
        : plan.stages.flatMap(stageNodes)),
      ...gapNodes(plan),
    ],
  };
}

function stageNodes(stage: MigrationStage): TreeNode[] {
  const findings = (status: Finding["status"], label: string, expanded = false): TreeNode[] => {
    const items = stage.findings.filter((finding) => finding.status === status);
    return items.length === 0
      ? []
      : [{ label, description: String(items.length), expanded, children: items.map(findingNode) }];
  };
  const excluded = stage.dependencies?.excluded ?? [];
  return [
    ...findings("affected", "Found in this project", true),
    ...findings("review", "Needs your review"),
    ...findings("not-checked", "Not checked"),
    ...(stage.manualCodeTasks.length > 0
      ? [
          {
            label: "Code to change by hand",
            description: String(stage.manualCodeTasks.length),
            children: stage.manualCodeTasks.map(({ file, line, api, reason }) => ({
              label: api,
              description: `${file}:${line}`,
              tooltip: reason,
              icon: "tools",
              file: { path: file, line },
            })),
          },
        ]
      : []),
    ...(stage.configurationChanges.length > 0
      ? [
          {
            label: "Configuration changes",
            description: String(stage.configurationChanges.length),
            children: stage.configurationChanges.map((change) => ({
              label: change.proposed === undefined ? change.current : `${change.current} → ${change.proposed}`,
              description: `${change.file} (${change.location})`,
              tooltip: change.guidance,
              icon: "edit",
              file: { path: change.file, ...(change.line === undefined ? {} : { line: change.line }) },
            })),
          },
        ]
      : []),
    ...(excluded.length > 0
      ? [
          {
            label: "Packages that exclude this version",
            description: String(excluded.length),
            children: excluded.map((item) => ({
              label: `${item.name} ${item.version}`,
              description: `supports ${item.engines}`,
              tooltip: item.alreadyExcluded ? "Also excludes the source version" : "Allows the source version",
              icon: "package",
            })),
          },
        ]
      : []),
  ];
}

function findingNode({ rule, evidence, explanation }: Finding): TreeNode {
  const [first] = evidence;
  return {
    label: rule.title.replaceAll("`", ""),
    description: first?.detail ?? `since ${rule.effectiveIn.join(", ")}`,
    tooltip: [rule.description, `What to do: ${rule.transformation.guidance}`, explanation].join("\n\n"),
    icon: SEVERITY_ICONS[rule.severity],
    ...(first?.file === undefined ? { command: "cimp.showMigrationPlan" } : { file: { path: first.file, ...(first.line === undefined ? {} : { line: first.line }) } }),
  };
}

function gapNodes(plan: MigrationPlan): TreeNode[] {
  return plan.knowledgeGaps.length === 0
    ? []
    : [
        {
          label: "What CIMP does not know",
          description: String(plan.knowledgeGaps.length),
          icon: "question",
          children: plan.knowledgeGaps.map((gap) => ({ label: gap, tooltip: gap })),
        },
      ];
}
