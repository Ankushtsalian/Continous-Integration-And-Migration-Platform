const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { LocalReleaseCatalog } = require("../out/core/version-management/LocalReleaseCatalog.js");
const { EvidenceBasedVersionDetector } = require("../out/core/version-management/SourceVersionDetection.js");
const { TargetAssessor } = require("../out/core/version-management/TargetAssessor.js");
const { parseNodeVersion } = require("../out/core/version-management/nodeVersionParser.js");
const { ProjectDiscovery } = require("../out/core/project-discovery/ProjectDiscovery.js");
const { MigrationSession } = require("../out/core/migration-orchestrator/MigrationSession.js");
const { WorkspaceReader } = require("../out/core/workspace/WorkspaceReader.js");

const repositoryRoot = path.join(__dirname, "..");
const catalogPath = path.join(repositoryRoot, "migration-rules/node/releases/release-lines.json");
const fixture = (name) => path.join(__dirname, "fixtures", name);
/** Fixed so lifecycle assertions do not change as releases age. */
const NOW = new Date("2026-12-04T12:00:00Z");

function runtimes(...versions) {
  return {
    runtimes: versions.map((text) => ({
      version: parseNodeVersion(text),
      origin: "PATH",
      executable: `/opt/node-${text}/bin/node`,
    })),
    warnings: [],
  };
}

/** Creates a throwaway workspace from `{ "relative/path": content }`. */
async function temporaryWorkspace(context, files) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cimp-test-")));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
  return root;
}

async function detect(root, localRuntimes = runtimes()) {
  const catalog = await LocalReleaseCatalog.load(catalogPath);
  const files = await WorkspaceReader.open(root);
  const metadata = await new ProjectDiscovery().discover(files);
  return new EvidenceBasedVersionDetector(catalog).detect(files, metadata, localRuntimes);
}

async function createSession(overrides = {}) {
  const catalog = await LocalReleaseCatalog.load(catalogPath);
  const logs = [];
  const session = new MigrationSession({
    discoverer: new ProjectDiscovery(),
    detector: new EvidenceBasedVersionDetector(catalog),
    runtimeProbe: { probe: async () => runtimes("22.15.0") },
    assessor: new TargetAssessor(catalog, () => NOW),
    logger: { log: (level, message, fields) => logs.push({ level, message, fields }) },
    ...overrides,
  });
  return { session, logs };
}

module.exports = { catalogPath, createSession, detect, fixture, NOW, repositoryRoot, runtimes, temporaryWorkspace };
