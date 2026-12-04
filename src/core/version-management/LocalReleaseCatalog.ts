import { readFile } from "node:fs/promises";
import type { LifecyclePhase } from "../../models/migration";
import type { NodeVersion } from "../../models/nodeVersion";
import { errorCode, isRecord } from "../../utils/guards";
import type { ReleaseCatalog, ReleaseComponents, ReleaseLine } from "../contracts";
import { parseNodeVersion, releaseLineId } from "./nodeVersionParser";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class LocalReleaseCatalog implements ReleaseCatalog {
  private constructor(
    public readonly retrievedOn: string,
    public readonly lines: readonly ReleaseLine[],
  ) {}

  public static async load(filePath: string): Promise<LocalReleaseCatalog> {
    let document: unknown;
    try {
      document = JSON.parse(await readFile(filePath, "utf8"));
    } catch (error) {
      const reason = error instanceof SyntaxError ? "invalid JSON" : errorCode(error);
      throw new Error(`The Node.js release catalog cannot be loaded (${reason}).`, { cause: error });
    }
    return LocalReleaseCatalog.parse(document);
  }

  public static parse(document: unknown): LocalReleaseCatalog {
    if (!isRecord(document) || document.schemaVersion !== 1 || document.technology !== "nodejs") {
      throw new Error("The release catalog is not a version 1 Node.js catalog.");
    }
    if (typeof document.retrievedOn !== "string" || !ISO_DATE.test(document.retrievedOn)) {
      throw new Error("The release catalog has no valid retrievedOn date.");
    }
    if (!Array.isArray(document.lines) || document.lines.length === 0) {
      throw new Error("The release catalog contains no release lines.");
    }
    const lines = document.lines.map(parseLine).sort((left, right) => compareIds(left.id, right.id));
    if (new Set(lines.map((line) => line.id)).size !== lines.length) {
      throw new Error("The release catalog contains a duplicate release line.");
    }
    return new LocalReleaseCatalog(document.retrievedOn, lines);
  }

  public lineOf(version: NodeVersion): ReleaseLine | undefined {
    const id = releaseLineId(version);
    return this.lines.find((line) => line.id === id);
  }

  public lineByCodename(codename: string): ReleaseLine | undefined {
    const wanted = codename.toLowerCase();
    return this.lines.find((line) => line.codename?.toLowerCase() === wanted);
  }

  public lifecycle(line: ReleaseLine, on: Date): LifecyclePhase {
    const today = on.toISOString().slice(0, 10);
    if (!line.start || !line.end) {
      return "unknown";
    }
    if (today < line.start) {
      return "not-yet-released";
    }
    if (today >= line.end) {
      return "end-of-life";
    }
    if (line.maintenance && today >= line.maintenance) {
      return "maintenance";
    }
    return line.lts && today >= line.lts ? "active-lts" : "current";
  }

  public linesBetween(from: NodeVersion, to: NodeVersion): readonly ReleaseLine[] {
    const fromId = releaseLineId(from);
    const toId = releaseLineId(to);
    if (fromId === undefined || toId === undefined) {
      return [];
    }
    return this.lines.filter((line) => compareIds(line.id, fromId) > 0 && compareIds(line.id, toId) <= 0);
  }
}

function parseLine(value: unknown): ReleaseLine {
  if (!isRecord(value) || typeof value.id !== "string" || !/^(?:0\.\d+|[1-9]\d*)$/.test(value.id)) {
    throw new Error("The release catalog contains a release line with an invalid id.");
  }
  const id = value.id;
  const isReleaseOfLine = (release: unknown): release is string => {
    const version = typeof release === "string" ? parseNodeVersion(release) : undefined;
    return version?.precision === "patch" && releaseLineId(version) === id;
  };
  if (!Array.isArray(value.releases) || !value.releases.every(isReleaseOfLine)) {
    throw new Error(`Release line ${id} contains an invalid release.`);
  }

  const dates: { start?: string; lts?: string; maintenance?: string; end?: string } = {};
  for (const key of ["start", "lts", "maintenance", "end"] as const) {
    const date = value[key];
    if (date === undefined) {
      continue;
    }
    if (typeof date !== "string" || !ISO_DATE.test(date)) {
      throw new Error(`Release line ${id} has an invalid ${key} date.`);
    }
    dates[key] = date;
  }
  return {
    id,
    releases: value.releases,
    components: parseComponents(value.components ?? [], id),
    ...dates,
    ...(typeof value.codename === "string" && value.codename !== "" ? { codename: value.codename } : {}),
  };
}

function parseComponents(value: unknown, id: string): ReleaseComponents[] {
  if (!Array.isArray(value)) {
    throw new Error(`Release line ${id} has invalid component versions.`);
  }
  return value.map((entry: unknown) => {
    const { since, abi, v8, openssl, npm } = isRecord(entry) ? entry : {};
    if (
      typeof since !== "string" ||
      typeof abi !== "string" ||
      typeof v8 !== "string" ||
      typeof openssl !== "string" ||
      typeof npm !== "string"
    ) {
      throw new Error(`Release line ${id} has invalid component versions.`);
    }
    return { since, abi, v8, openssl, npm };
  });
}

function compareIds(left: string, right: string): number {
  const [leftMajor = 0, leftMinor = 0] = left.split(".").map(Number);
  const [rightMajor = 0, rightMinor = 0] = right.split(".").map(Number);
  return leftMajor - rightMajor || leftMinor - rightMinor;
}
