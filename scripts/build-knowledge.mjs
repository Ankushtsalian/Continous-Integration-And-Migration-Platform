// Maintainer tool: regenerates the generated rule packs from files that the
// maintainer has already downloaded. It performs no network I/O.
//
// <input>/deprecations.md    doc/api/deprecations.md from nodejs/node (main)
// <input>/index.json         https://nodejs.org/dist/index.json
// <input>/options/<v>.cc     src/node_options.cc at tag <v>, for example v22.0.0.cc.
//                            Provide the first and last release of every line from
//                            12 on, and every release of a line in which a flag
//                            disappears after the first release. The tool says so
//                            when one is missing.
//
// Usage: node scripts/build-knowledge.mjs <input> <retrieved YYYY-MM-DD>
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const [input, retrievedOn] = process.argv.slice(2);
if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(retrievedOn ?? "")) {
  console.error("Usage: build-knowledge.mjs <input folder> <YYYY-MM-DD>");
  process.exit(1);
}
const outputRoot = fileURLToPath(new URL("../migration-rules/node/", import.meta.url));
const releases = JSON.parse(readFileSync(path.join(input, "index.json"), "utf8"))
  .filter(({ version }) => /^v\d+\.\d+\.\d+$/.test(version))
  .reverse();
const majorOf = (version) => Number(/^v?(\d+)/.exec(version)[1]);
const newestMajor = Math.max(...releases.map(({ version }) => majorOf(version)));

/**
 * Deprecations that are not about an API in source code, so that the title says nothing about
 * how to find them. Without these, CIMP could not check them and would ask an assistant to search.
 */
const DETECTION_BY_CODE = {
  // `node debug`: a command in scripts and Dockerfiles, not code.
  DEP0068: { kind: "node-command", commands: ["debug"] },
  // Keys that end with "/" in "exports" and "imports" of package.json.
  DEP0148: { kind: "package-exports", check: "folder-mapping" },
  // Only native addons call Node-API.
  DEP0168: { kind: "native-addon" },
};

const flagsWithDeprecationCode = new Set();
writeDeprecations();
writeRemovedFlags();
writeNativeAbi();

function writeDeprecations() {
  const text = readFileSync(path.join(input, "deprecations.md"), "utf8");
  const sections = text.slice(text.indexOf("## List of deprecated APIs")).split(/^### (?=DEP\d{4}:)/m).slice(1);
  const strength = { documented: 1, application: 2, runtime: 3, removed: 4 };
  const deprecated = [];
  const removed = [];

  for (const section of sections) {
    const [heading] = section.split("\n", 1);
    const [, code, rawTitle] = /^(DEP\d{4}): (.*)$/.exec(heading);
    const title = rawTitle.replaceAll("\\", "");
    const { changes = [] } = parse(/<!-- YAML\n([\s\S]*?)-->/.exec(section)[1]);
    const type = /^Type: (.*)$/m.exec(section)?.[1] ?? "";
    const body = describe(section) || title.replaceAll("`", "");

    const history = changes
      .map((change) => ({
        state: classify(change.description, code),
        // Leaves out prereleases and REPLACEME, which marks a change that is not in any release yet.
        versions: [change.version]
          .flat()
          .filter((version) => /^v[0-9]+[.][0-9]+[.][0-9]+$/.test(version))
          .map((version) => version.slice(1)),
        reference: change["pr-url"],
      }))
      .filter(({ state, versions }) => state !== undefined && versions.length > 0)
      .reverse(); // oldest first

    const rules = [];
    history.forEach((entry, index) => {
      if (entry.state === "revoked" || history[index - 1]?.state === entry.state) {
        return;
      }
      // A later, weaker state means that this one was taken back.
      const reversal = history
        .slice(index + 1)
        .find((later) => later.state === "revoked" || strength[later.state] < strength[entry.state]);
      const base = `${code}-${entry.state}`;
      const duplicates = rules.filter((rule) => rule.id.startsWith(base)).length;
      rules.push({
        id: duplicates ? `${base}-${duplicates + 1}` : base,
        title: {
          documented: `${title}: documentation-only deprecation`,
          application: `${title}: deprecated, with a warning for application code`,
          runtime: `${title}: deprecated, with a warning`,
          removed: `${title}: end of life`,
        }[entry.state],
        description: body,
        category: entry.state === "removed" ? "removed-api" : "deprecated-api",
        effectiveIn: entry.versions,
        ...(reversal ? { until: reversal.versions } : {}),
        severity: { documented: "info", application: "warning", runtime: "warning", removed: "breaking" }[entry.state],
        risk: { documented: "low", application: "low", runtime: "low", removed: "medium" }[entry.state],
        detection: DETECTION_BY_CODE[code] ?? detectionFor(title, type),
        references: [entry.reference, "https://nodejs.org/api/deprecations.html"].flat().filter(Boolean),
        ...(rules.length ? { supersedes: rules.map((rule) => rule.id) } : {}),
      });
    });
    for (const rule of rules) {
      (rule.category === "removed-api" ? removed : deprecated).push(rule);
    }
  }

  const common = {
    sources: ["https://github.com/nodejs/node/blob/main/doc/api/deprecations.md"],
    coverage: {
      area: "deprecations",
      fromLine: "4",
      toLine: String(newestMajor),
      completeness: "complete",
      note: "Covers every deprecation that Node.js documents with a DEP code.",
    },
  };
  writePack("deprecated-apis/deprecations.json", {
    id: "node-deprecated-apis",
    title: "Deprecated Node.js APIs",
    ...common,
    defaults: {
      confidence: "high",
      transformation: { kind: "manual", guidance: "Replace the deprecated API as described." },
      validation: ["Run the tests with --trace-deprecation and confirm that the warning is gone."],
      rollback: "Restore the previous source code.",
    },
    rules: deprecated,
  });
  writePack("removed-apis/removals.json", {
    id: "node-removed-apis",
    title: "Removed Node.js APIs",
    ...common,
    defaults: {
      confidence: "high",
      transformation: { kind: "manual", guidance: "Stop using this API before the upgrade, as described." },
      validation: ["Run the code paths that used this API on the target version."],
      rollback: "Restore the previous source code and Node.js version.",
    },
    rules: removed,
  });
}

/** The opening paragraphs and lists, as plain text of a readable length. */
function describe(section) {
  let text = "";
  for (const paragraph of section.replace(/```[\s\S]*?```/g, "").slice(section.indexOf("Type: ")).split(/\n\n+/).slice(1)) {
    if (/^(?:<|#|>|\[[^\]]+\]:)/.test(paragraph)) {
      continue;
    }
    const plain = paragraph
      .replace(/\[([^\]]+)\](?:\[[^\]]*\]|\([^)]*\))/g, "$1")
      .replace(/^\* /, "- ")
      .replace(/\n\s*\* /g, "; ")
      .replace(/[`\\]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text !== "" && text.length + plain.length > 900) {
      break;
    }
    text = `${text} ${plain}`.trim();
  }
  return (
    text
      // Introduces an online codemod command, which CIMP neither contains nor runs.
      .replace(/\s*An automated migration is available[^:.]*[:.]/g, "")
      // Introduced a code sample that is left out.
      .replace(/:$/, ".")
  );
}

function classify(description, code) {
  const text = description.replace(/\s+/g, " ");
  const states = [
    [/revoked/i, "revoked"],
    [/code has been assigned|support for `--pending|^Superseded|^DEP0169 covers/i, undefined],
    [/^DEP0169 deprecates/i, "documented"],
    [/^Application/i, "application"],
    [/^Runtime/i, "runtime"],
    [/^(?:Documentation|Compile-time)/i, "documented"],
    [/^End-of-life|removed/i, "removed"],
  ];
  const match = states.find(([pattern]) => pattern.test(text));
  if (!match) {
    throw new Error(`${code}: unrecognized change "${text}". Extend classify().`);
  }
  return match[1];
}

function detectionFor(title, type) {
  const flag = /^`(--[a-z][\w-]*)/.exec(title)?.[1];
  if (flag?.startsWith("--with-")) {
    return { kind: "manual", target: "How your Node.js binary is compiled" }; // A build option of Node.js itself.
  }
  if (flag) {
    flagsWithDeprecationCode.add(flag);
    return { kind: "runtime-flag", flags: [flag] };
  }
  if (/Compile-time/.test(type) || /`(?:node::|v8::|napi_)/.test(title)) {
    return { kind: "native-addon" };
  }
  return { kind: "source-code", target: title.replaceAll("`", "") };
}

/** Uses Node.js's own option parser: a flag missing from the docs may still be accepted. */
function writeRemovedFlags() {
  const folder = path.join(input, "options");
  const accepted = new Map(
    readdirSync(folder).map((name) => [
      name.slice(0, -".cc".length),
      new Set(
        [...readFileSync(path.join(folder, name), "utf8").matchAll(/Add(?:Option|Alias)\(\s*"(--[a-z][a-z-]*)=?"/g)].map(
          (match) => match[1],
        ),
      ),
    ]),
  );
  const load = (version) => {
    const flags = accepted.get(version);
    if (!flags) {
      throw new Error(`options/${version}.cc is needed.`);
    }
    return flags;
  };
  const line = (major) => releases.map(({ version }) => version).filter((version) => majorOf(version) === major);

  const rules = [];
  for (let major = 13; major <= newestMajor; major += 1) {
    const previous = load(line(major - 1).at(-1));
    const versions = line(major);
    for (const flag of previous) {
      const goneForGood = !Array.from({ length: newestMajor - major + 1 }, (_, i) => load(line(major + i).at(-1))).some(
        (flags) => flags.has(flag),
      );
      // V8's own flags are passed through, --no- forms became automatic, and some have a DEP rule.
      if (!goneForGood || /^--(?:no-|harmony)/.test(flag) || flagsWithDeprecationCode.has(flag)) {
        continue;
      }
      const firstWithout = versions.find((version) => !load(version).has(flag));
      rules.push({
        id: `flag-removed-${flag.slice(2)}`,
        title: `${flag} is no longer accepted`,
        description: `Node.js exits with "bad option" when it is started with ${flag}.`,
        category: "cli-flag",
        effectiveIn: [firstWithout.slice(1)],
        severity: "breaking",
        risk: "low",
        detection: { kind: "runtime-flag", flags: [flag] },
        references: [`https://github.com/nodejs/node/blob/${firstWithout}/src/node_options.cc`],
      });
    }
  }
  writePack("runtime-config/removed-flags.json", {
    id: "node-removed-flags",
    title: "Removed Node.js command-line flags",
    sources: ["https://github.com/nodejs/node/blob/main/src/node_options.cc"],
    coverage: {
      area: "command-line flags",
      fromLine: "13",
      toLine: String(newestMajor),
      completeness: "complete",
      note: "Covers flags defined by Node.js. Flags that belong to V8 are not covered.",
    },
    defaults: {
      confidence: "high",
      transformation: { kind: "manual", guidance: "Remove the flag, or use its replacement if there is one." },
      validation: ["Start the application on the target version with its usual command."],
      rollback: "Restore the previous command and Node.js version.",
    },
    rules,
  });
}

function writeNativeAbi() {
  const rules = [];
  let previous;
  for (const { version, modules } of releases) {
    if (majorOf(version) < 4 || modules === previous) {
      continue;
    }
    if (previous !== undefined) {
      rules.push({
        id: `native-abi-${modules}`,
        title: `Native addons must be rebuilt for ABI ${modules}`,
        description: `Node.js ${version.slice(1)} changes NODE_MODULE_VERSION from ${previous} to ${modules}. Addons compiled for an older version fail to load, unless they use only Node-API.`,
        category: "native",
        effectiveIn: [version.slice(1)],
        severity: "breaking",
        risk: "medium",
        detection: { kind: "native-addon" },
        references: ["https://nodejs.org/dist/index.json", "https://nodejs.org/api/n-api.html"],
        ...(rules.length ? { supersedes: rules.map((rule) => rule.id) } : {}),
      });
    }
    previous = modules;
  }
  writePack("compatibility/native-abi.json", {
    id: "node-native-abi",
    title: "Native addon ABI changes",
    sources: ["https://nodejs.org/dist/index.json"],
    coverage: {
      area: "native addon ABI",
      fromLine: "5",
      toLine: String(newestMajor),
      completeness: "complete",
      note: "Covers NODE_MODULE_VERSION. It does not show whether an addon's source still compiles.",
    },
    defaults: {
      confidence: "high",
      transformation: {
        kind: "manual",
        guidance: "Reinstall dependencies on the target version. Upgrade addons that have no build for it.",
      },
      validation: ["Load every native addon on the target version."],
      rollback: "Reinstall dependencies on the previous Node.js version.",
    },
    rules,
  });
}

function writePack(relativePath, { rules, ...header }) {
  if (rules.length === 0) {
    throw new Error(`No rules were found for ${relativePath}`);
  }
  const seen = new Set();
  for (const { id } of rules) {
    if (seen.has(id)) {
      throw new Error(`Duplicate rule ${id}`);
    }
    seen.add(id);
  }
  const pack = { schemaVersion: 1, kind: "rule-pack", technology: "nodejs", retrievedOn, ...header, rules: "@@" };
  // One rule per text line keeps updates reviewable.
  const body = JSON.stringify(pack, null, 2).replace(
    '"@@"',
    () => `[\n${rules.map((rule) => `    ${JSON.stringify(rule)}`).join(",\n")}\n  ]`,
  );
  const file = path.join(outputRoot, relativePath);
  if (!existsSync(path.dirname(file))) {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  writeFileSync(file, `${body}\n`);
  console.log(`${relativePath}: ${rules.length} rules`);
}
