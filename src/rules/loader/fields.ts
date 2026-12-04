import semver from "semver";

export class RulePackError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RulePackError";
  }
}

export function text(record: Record<string, unknown>, key: string, owner: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new RulePackError(`${owner} needs a text value for "${key}".`);
  }
  return value;
}

/** Ids appear in reports and commands, so they have no spaces, quotes or markup. */
export function identifier(record: Record<string, unknown>, key: string, owner: string): string {
  const value = text(record, key, owner);
  if (!/^[\w@$][\w@$./:-]{0,199}$/.test(value)) {
    throw new RulePackError(`${owner} has an invalid value for "${key}". Use letters, digits and . / : - _.`);
  }
  return value;
}

export function texts(record: Record<string, unknown>, key: string, owner: string, minimum = 0): string[] {
  const value = record[key] ?? [];
  if (!Array.isArray(value) || value.length < minimum) {
    throw new RulePackError(`${owner} needs a list for "${key}".`);
  }
  return value.map((item: unknown) => text({ [key]: item }, key, owner));
}

export function releases(record: Record<string, unknown>, key: string, owner: string): string[] {
  const versions = texts(record, key, owner, 1);
  if (versions.some((version) => semver.valid(version) !== version || semver.prerelease(version) !== null)) {
    throw new RulePackError(`${owner} needs exact releases for "${key}".`);
  }
  return versions;
}

export function choice<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  owner: string,
): T {
  const value = allowed.find((item) => item === record[key]);
  if (value === undefined) {
    throw new RulePackError(`${owner} has an invalid value for "${key}".`);
  }
  return value;
}
