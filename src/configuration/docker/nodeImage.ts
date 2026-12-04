import type { EvidenceSource, VersionDeclaration } from "../../models/versionEvidence";

/** Tag segments that select a base OS, not a version. `node:alpine` means latest. */
const IMAGE_VARIANT =
  /^(?:alpine[\d.]*|slim|onbuild|wheezy|jessie|stretch|buster|bullseye|bookworm|trixie|windowsservercore|nanoserver)$/;

const UNSET = "<unset>";

export interface NodeImage {
  /** Version text taken from the tag, such as `20.11.1` or `lts/*`. */
  readonly version?: string;
  readonly unresolvedReason?: string;
}

/**
 * Recognizes images whose repository is named `node` (official, mirrored,
 * cimg/node, bitnami/node) and distroless `nodejsNN`. Returns undefined for others.
 */
export function parseNodeImage(reference: string): NodeImage | undefined {
  const [name = "", digest] = reference.trim().split("@");
  const lastSegment = name.slice(name.lastIndexOf("/") + 1);
  const colon = lastSegment.indexOf(":");
  const repository = (colon === -1 ? lastSegment : lastSegment.slice(0, colon)).toLowerCase();
  const tag = colon === -1 ? undefined : lastSegment.slice(colon + 1).toLowerCase();

  const distroless = /^nodejs(\d+)(?:-debian\d+)?$/.exec(repository);
  if (distroless) {
    return { version: distroless[1] };
  }
  if (repository !== "node") {
    return undefined;
  }
  if (tag === undefined) {
    return digest === undefined
      ? { version: "latest" }
      : { unresolvedReason: "The image is pinned by digest only, which does not reveal its version." };
  }
  if (tag.includes(UNSET)) {
    return { unresolvedReason: "The image tag uses a variable whose value is not set in this file." };
  }

  const [selector = ""] = tag.split("-");
  if (IMAGE_VARIANT.test(selector)) {
    return { version: "latest" };
  }
  if (selector === "lts") {
    return { version: "lts/*" };
  }
  // Anything else non-numeric is a codename (`hydrogen`) or stays unrecognized downstream.
  return { version: selector };
}

/**
 * Expands `$NAME`, `${NAME}`, `${NAME:-default}` and `${NAME-default}`.
 * Values come only from the same file; environment and .env files are not used.
 */
export function expandVariables(text: string, lookup: (name: string) => string | undefined): string {
  return text.replace(
    /\$(?:\{([A-Za-z_]\w*)(?:(:?[-?+])([^}]*))?\}|([A-Za-z_]\w*))/g,
    (_match, braced: string | undefined, operator: string | undefined, argument: string | undefined, plain: string | undefined) => {
      const value = lookup(braced ?? plain ?? "");
      if (operator?.endsWith("+")) {
        return value ? (argument ?? "") : "";
      }
      if (value) {
        return value;
      }
      return operator?.endsWith("-") ? (argument ?? "") : UNSET;
    },
  );
}

/** Builds evidence for one image reference; undefined when it is not a Node.js image. */
export function imageDeclaration(
  source: EvidenceSource,
  location: string,
  references: readonly string[],
  line?: number,
): VersionDeclaration | undefined {
  const images = references.flatMap((reference) => parseNodeImage(reference) ?? []);
  if (images.length === 0) {
    return undefined;
  }
  const unresolvedReason = images.find((image) => image.unresolvedReason)?.unresolvedReason;
  return {
    source,
    role: "declaration",
    location,
    ...(line === undefined ? {} : { line }),
    values: images.flatMap((image) => image.version ?? []),
    ...(unresolvedReason === undefined ? {} : { unresolvedReason }),
  };
}
