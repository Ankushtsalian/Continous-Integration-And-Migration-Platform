import type { MigrationPlan, PlanComparison } from "../../models/migrationPlan";
import { unique } from "../../utils/guards";

/** States the differences between the strategies. The choice stays with the developer. */
export function comparePlans(direct: MigrationPlan, sequential: MigrationPlan): PlanComparison {
  const path = [sequential.source.text, ...sequential.stages.map((stage) => stage.to.text)];
  const inDirect = new Set(direct.stages.flatMap((stage) => stage.findings.map((finding) => finding.rule.id)));
  const onlyInSequential = unique(
    sequential.stages
      .flatMap((stage) => stage.findings)
      .filter((finding) => !inDirect.has(finding.rule.id))
      .map((finding) => finding.rule.id),
  );

  const observations: string[] = [];
  if (sequential.stages.length === direct.stages.length) {
    observations.push("There is no LTS release between the source and the target, so both strategies are the same.");
  } else {
    observations.push(
      `Direct needs one round of testing. Sequential needs ${sequential.stages.length}, but a failure points to a smaller set of changes.`,
    );
    const warnings = sequential.stages
      .flatMap((stage) => stage.findings)
      .filter((finding) => onlyInSequential.includes(finding.rule.id) && finding.rule.category === "deprecated-api");
    if (warnings.length > 0) {
      observations.push(
        `Sequential stops at releases that still print warnings for ${warnings.length} APIs that a later release removes or treats differently. Those warnings help you find uses.`,
      );
    }
    const largest = Math.max(...sequential.stages.map(openFindings));
    observations.push(
      `Open items to check in one step: ${direct.stages.reduce((total, stage) => total + openFindings(stage), 0)} with direct, at most ${largest} with sequential.`,
    );
    const missing = sequential.stages.filter((stage) => stage.localRuntimes.length === 0).map((stage) => stage.to.text);
    if (missing.length > 0) {
      observations.push(`Sequential needs runtimes that were not found on this machine: ${missing.join(", ")}.`);
    }
    const unsupported = sequential.stages.slice(0, -1).filter((stage) => stage.lifecycle.startsWith("End of life"));
    if (unsupported.length > 0) {
      observations.push(
        `These sequential stops are end of life, so use them for testing only: ${unsupported.map((stage) => stage.to.text).join(", ")}.`,
      );
    }
  }
  return {
    directStages: direct.stages.length,
    sequentialStages: sequential.stages.length,
    sequentialPath: path,
    onlyInSequential,
    observations,
  };
}

function openFindings(stage: MigrationPlan["stages"][number]): number {
  return stage.findings.filter((finding) => finding.status !== "not-found").length;
}
