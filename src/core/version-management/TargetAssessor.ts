import semver from "semver";
import type { LocalRuntimeReport } from "../../models/localRuntime";
import type { LifecyclePhase, MigrationDirection, TargetAssessment } from "../../models/migration";
import type { NodeVersion } from "../../models/nodeVersion";
import type { ReleaseCatalog, ReleaseLine } from "../contracts";
import { compareVersions, parseNodeVersion, releaseLineId } from "./nodeVersionParser";

export type VersionInputResult =
  | { readonly ok: true; readonly version: NodeVersion }
  | { readonly ok: false; readonly reason: string };

/**
 * Accepts any Node.js version and describes it using local facts. There is no
 * list of supported source/target pairs: only input that cannot be a Node.js
 * release is rejected.
 */
export class TargetAssessor {
  public constructor(
    public readonly catalog: ReleaseCatalog,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public parseInput(input: string): VersionInputResult {
    const text = input.trim();
    const byCodename = this.catalog.lineByCodename(text.replace(/^lts\//i, ""));
    const version = parseNodeVersion(byCodename?.id ?? text);
    if (!version) {
      return { ok: false, reason: "Enter a version such as 22, 22.15 or 22.15.0, or an LTS codename such as Jod." };
    }
    if (releaseLineId(version) === undefined) {
      return { ok: false, reason: "Versions before Node.js 4 need a minor version, such as 0.12." };
    }
    if (this.existence(version) === "never-published") {
      return { ok: false, reason: `Node.js ${version.text} was never published.` };
    }
    return { ok: true, version };
  }

  public assess(
    version: NodeVersion,
    source: NodeVersion | undefined,
    localRuntimes: LocalRuntimeReport,
  ): TargetAssessment {
    const line = this.catalog.lineOf(version);
    const lifecycle = line ? this.catalog.lifecycle(line, this.now()) : "unknown";
    const existence = this.existence(version) === "published" ? "published" : "unverified";
    const matching = localRuntimes.runtimes.filter((runtime) =>
      semver.satisfies(runtime.version.text, version.range),
    );
    const direction = directionOf(source, version);
    const crossed = source ? this.catalog.linesBetween(source, version) : [];

    const notices: string[] = [];
    if (lifecycle === "end-of-life") {
      notices.push(`Node.js ${line?.id} no longer receives security fixes.`);
    }
    if (existence === "unverified") {
      notices.push(
        `Node.js ${version.text} is not in the bundled catalog (${this.catalog.retrievedOn}), so CIMP cannot confirm that it has been released.`,
      );
    }
    if (matching.length === 0) {
      notices.push(
        "No matching Node.js runtime was found on this machine. Static analysis is possible, but runtime validation is not.",
      );
    }
    if (direction === "downgrade") {
      notices.push("The target is older than the source, so this is a downgrade.");
    }
    if (direction === "source-unknown") {
      notices.push("The source version is not settled. Set it before planning a migration.");
    }

    return {
      version,
      lifecycle,
      lifecycleDetail: this.describeLine(line),
      existence,
      localRuntimes: matching,
      direction,
      releaseLinesCrossed: crossed.map((entry) => entry.id),
      notices,
    };
  }

  public describeLine(line: ReleaseLine | undefined): string {
    const lifecycle: LifecyclePhase = line ? this.catalog.lifecycle(line, this.now()) : "unknown";
    const name = line?.codename ? ` (${line.codename})` : "";
    switch (lifecycle) {
      case "current":
        return `Current release${name}, supported until ${line?.end}`;
      case "active-lts":
        return `Active LTS${name}, supported until ${line?.end}`;
      case "maintenance":
        return `Maintenance${name}, supported until ${line?.end}`;
      case "end-of-life":
        return `End of life${name} since ${line?.end}`;
      case "not-yet-released":
        return `Not yet released, planned for ${line?.start}`;
      case "unknown":
        return "Support status unknown";
    }
  }

  private existence(version: NodeVersion): "published" | "unverified" | "never-published" {
    const line = this.catalog.lineOf(version);
    if (!line) {
      const newest = this.catalog.lines.at(-1);
      return newest && version.major > Number(newest.id) ? "unverified" : "never-published";
    }
    if (line.releases.some((release) => semver.satisfies(release, version.range))) {
      return "published";
    }
    // A gap inside the known history is an error; beyond its end the catalog is just older.
    const newestRelease = parseNodeVersion(line.releases.at(-1) ?? "");
    const finished = version.major === 0 || (line.end !== undefined && line.end <= this.catalog.retrievedOn);
    const beyondKnown = !newestRelease || compareVersions(version, newestRelease) > 0;
    return !finished && beyondKnown ? "unverified" : "never-published";
  }
}

function directionOf(source: NodeVersion | undefined, target: NodeVersion): MigrationDirection {
  if (!source) {
    return "source-unknown";
  }
  if (source.text === target.text) {
    return "same-version";
  }
  const order = compareVersions(target, source);
  return order > 0 ? "upgrade" : order < 0 ? "downgrade" : "same-line";
}
