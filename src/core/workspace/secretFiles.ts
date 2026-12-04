/**
 * Files that commonly hold credentials. They are never opened, even though some
 * (for example .npmrc) can also carry harmless runtime settings.
 */
const SECRET_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env(?:$|[.\-_])/,
  /\.env$/,
  /^\.envrc$/,
  /^\.(?:npmrc|yarnrc|yarnrc\.yml|netrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg)$/,
  /^_netrc$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)$/,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/,
  /^(?:credentials?|secrets?)(?:\.(?:json|ya?ml|toml|ini|txt|enc))?$/,
  /[.\-_]secrets?\.(?:json|ya?ml|toml|ini)$/,
  /^service-?account.*\.json$/,
  // Source files with these names often hold hardcoded values.
  /^(?:.*[.\-_])?(?:credentials?|secrets?)\.[cm]?[jt]sx?$/,
];

const SECRET_DIRECTORIES = new Set([".aws", ".gnupg", ".ssh", ".kube"]);

/** Listed by name, so that reports can say what was left out, but never opened. */
const UNREAD_DIRECTORIES = new Set(["secret", "secrets", ".secrets", "credentials"]);

export function isSecretPath(relativePath: string): boolean {
  const segments = relativePath.toLowerCase().split(/[\\/]/);
  const fileName = segments.pop() ?? "";
  return (
    segments.some((segment) => SECRET_DIRECTORIES.has(segment) || UNREAD_DIRECTORIES.has(segment)) ||
    // Repositories also keep Dockerfiles in .docker, so only its credential file is excluded.
    (segments.at(-1) === ".docker" && fileName === "config.json") ||
    SECRET_FILE_PATTERNS.some((pattern) => pattern.test(fileName))
  );
}

export function isSecretDirectory(name: string): boolean {
  return SECRET_DIRECTORIES.has(name.toLowerCase());
}
