import * as vscode from "vscode";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import { PLAN_AREAS, type MigrationStrategy, type PlanArea } from "../models/migrationPlan";

const AREA_LABELS: Readonly<Record<PlanArea, { label: string; description: string }>> = {
  runtime: { label: "Runtime", description: "APIs, behavior, defaults and platforms" },
  configuration: { label: "Configuration", description: "Version declarations and command-line flags" },
  dependencies: { label: "Dependencies", description: "Supported versions, native addons and npm" },
};

/** `input` can be "direct" or "sequential" to skip the picker. */
export async function selectMigrationStrategy(session: MigrationSession, input: unknown): Promise<void> {
  const planning = session.state?.planning;
  if (planning?.status !== "ready") {
    explain(session);
    return;
  }
  const { comparison, selected } = planning;
  const choice: MigrationStrategy | undefined =
    input === "direct" || input === "sequential"
      ? input
      : (
          await vscode.window.showQuickPick(
            (["direct", "sequential"] as const).map((strategy) => ({
              strategy,
              label: strategy === "direct" ? "Direct" : "Sequential",
              description: strategy === selected ? "selected" : "",
              detail:
                strategy === "direct"
                  ? `One upgrade: ${planning.plans.direct.source.text} → ${planning.plans.direct.target.text}`
                  : `${comparison.sequentialStages} stage${comparison.sequentialStages === 1 ? "" : "s"}: ${comparison.sequentialPath.join(" → ")}`,
            })),
            { title: "Migration Strategy", placeHolder: "Both strategies cover every release in between" },
          )
        )?.strategy;
  if (choice) {
    session.setStrategy(choice);
  }
}

export async function selectMigrationScope(session: MigrationSession, input: unknown): Promise<void> {
  const planning = session.state?.planning;
  if (planning?.status !== "ready") {
    explain(session);
    return;
  }
  const current = planning.plans[planning.selected].scope;
  const requested = Array.isArray(input) ? PLAN_AREAS.filter((area) => input.includes(area)) : undefined;
  const scope =
    requested ??
    (
      await vscode.window.showQuickPick(
        PLAN_AREAS.map((area) => ({ area, ...AREA_LABELS[area], picked: current.includes(area) })),
        { title: "Migration Scope", placeHolder: "Choose what the plan covers", canPickMany: true },
      )
    )?.map((item) => item.area);
  if (scope?.length === 0) {
    void vscode.window.showWarningMessage("Select at least one area. The scope was not changed.");
  } else if (scope) {
    session.setScope(scope);
  }
}

function explain(session: MigrationSession): void {
  const planning = session.state?.planning;
  void vscode.window.showInformationMessage(
    planning?.status === "unavailable" ? planning.reason : "Analyze the workspace before planning a migration.",
  );
}
