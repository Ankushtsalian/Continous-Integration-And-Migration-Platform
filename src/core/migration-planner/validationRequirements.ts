import type { LocalRuntime } from "../../models/localRuntime";
import type { Finding, ValidationRequirement } from "../../models/migrationPlan";
import type { NodeVersion } from "../../models/nodeVersion";
import type { ProjectMetadata } from "../../models/projectMetadata";

/** Says what must be checked after a stage and whether this project has the means. Runs nothing. */
export function planValidation(
  project: ProjectMetadata,
  target: NodeVersion,
  localRuntimes: readonly LocalRuntime[],
  findings: readonly Finding[],
): ValidationRequirement[] {
  const [runtime] = localRuntimes;
  const script = (title: string, name: string): ValidationRequirement =>
    project.packageManifest.scripts.includes(name)
      ? { title, availability: "available", detail: `Script "${name}" in package.json` }
      : { title, availability: "not-available", detail: `package.json has no "${name}" script` };
  const hasTool = (name: string): boolean => project.tools.some((tool) => tool.name === name);

  const requirements: ValidationRequirement[] = [
    runtime
      ? { title: "Target runtime", availability: "available", detail: `Node.js ${runtime.version.text} (${runtime.origin})` }
      : {
          title: "Target runtime",
          availability: "not-available",
          detail: `Install Node.js ${target.text} yourself. CIMP never downloads runtimes.`,
        },
    {
      title: "Clean dependency installation",
      availability: "manual",
      detail: "Delete node_modules and reinstall with the target version.",
    },
  ];
  if (hasTool("TypeScript")) {
    requirements.push({ title: "Type check", availability: "available", detail: "Run tsc --noEmit" });
  }
  if (hasTool("ESLint")) {
    requirements.push({ title: "Lint", availability: "available", detail: "Run ESLint" });
  }
  requirements.push(script("Build", "build"), script("Tests", "test"));

  const open = findings.filter((finding) => finding.status === "affected" || finding.status === "review");
  for (const detail of new Set(open.flatMap((finding) => finding.rule.validation))) {
    requirements.push({ title: "Check for a finding", availability: "manual", detail });
  }
  return requirements;
}
