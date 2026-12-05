const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { LocalReleaseCatalog } = require("../out/core/version-management/LocalReleaseCatalog.js");
const { EvidenceBasedVersionDetector } = require("../out/core/version-management/SourceVersionDetection.js");
const { TargetAssessor } = require("../out/core/version-management/TargetAssessor.js");
const { parseNodeVersion } = require("../out/core/version-management/nodeVersionParser.js");
const { ProjectDiscovery } = require("../out/core/project-discovery/ProjectDiscovery.js");
const { MigrationSession } = require("../out/core/migration-orchestrator/MigrationSession.js");
const { RuleBasedMigrationPlanner } = require("../out/core/migration-planner/MigrationPlanner.js");
const { loadKnowledge } = require("../out/rules/loader/rulePackLoader.js");
const { ParserSyntaxChecker } = require("../out/codemod/ParserSyntaxChecker.js");
const { MigrationExecutor } = require("../out/core/migration-executor/MigrationExecutor.js");
const { HandoverTracker } = require("../out/core/migration-executor/HandoverTracker.js");
const { SnapshotStore } = require("../out/rollback/SnapshotStore.js");
const { ProjectValidator } = require("../out/validation/ProjectValidator.js");
const { SourceCodeAnalyzer } = require("../out/codemod/SourceCodeAnalyzer.js");
const { RuleRegistry } = require("../out/rules/registry/RuleRegistry.js");
const { WorkspaceReader } = require("../out/core/workspace/WorkspaceReader.js");

const repositoryRoot = path.join(__dirname, "..");
const catalogPath = path.join(repositoryRoot, "migration-rules/node/releases/release-lines.json");
const rulesPath = path.join(repositoryRoot, "migration-rules/node");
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

/** A valid rule pack in which tests override single rule fields. */
function createPack(id, rules) {
  return {
    schemaVersion: 1,
    kind: "rule-pack",
    technology: "nodejs",
    id,
    title: id,
    retrievedOn: "2026-01-01",
    sources: ["test"],
    coverage: { area: "test", fromLine: "4", toLine: "26", completeness: "complete", note: "test" },
    defaults: {
      title: "Title",
      description: "Description",
      category: "behavior",
      effectiveIn: ["17.0.0"],
      severity: "warning",
      confidence: "high",
      risk: "low",
      detection: { kind: "manual", target: "x" },
      transformation: { kind: "manual", guidance: "x" },
      validation: ["x"],
      rollback: "x",
      references: ["x"],
    },
    rules,
  };
}

async function createPlanner(packs, sourcePacks) {
  const knowledge = packs ? { packs, sourcePacks } : await loadKnowledge(rulesPath);
  const assessor = new TargetAssessor(await LocalReleaseCatalog.load(catalogPath), () => NOW);
  const registry = new RuleRegistry(knowledge.packs, knowledge.sourcePacks);
  return { assessor, registry, planner: new RuleBasedMigrationPlanner(registry, assessor) };
}

/** Where task lists go in tests that do not write them. Tests that write them choose their own. */
const testHandoverFolder = (root) => path.join(os.tmpdir(), "cimp-test-team", "projects", path.basename(root));

async function createSession({ storage = path.join(os.tmpdir(), "cimp-no-history"), ...overrides } = {}) {
  const catalog = await LocalReleaseCatalog.load(catalogPath);
  const { assessor, planner, registry } = await createPlanner();
  const logs = [];
  const logger = { log: (level, message, fields) => logs.push({ level, message, fields }) };
  const runStore = overrides.runStore ?? new SnapshotStore(storage, logger);
  const syntax = new ParserSyntaxChecker();
  const session = new MigrationSession({
    discoverer: new ProjectDiscovery(),
    detector: new EvidenceBasedVersionDetector(catalog),
    runtimeProbe: { probe: async () => runtimes("22.15.0") },
    assessor,
    planner,
    sourceAnalyzer: new SourceCodeAnalyzer(registry.sourceRules),
    runStore,
    executor: new MigrationExecutor(runStore, syntax, logger),
    handovers: new HandoverTracker(runStore, logger),
    validator: new ProjectValidator(syntax),
    logger,
    handoverFolder: testHandoverFolder,
    ...overrides,
  });
  return { session, logs };
}

module.exports = {
  catalogPath,
  createPack,
  createPlanner,
  createSession,
  detect,
  fixture,
  NOW,
  repositoryRoot,
  rulesPath,
  runtimes,
  temporaryWorkspace,
};
