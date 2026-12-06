/**
 * A small program for assistants such as Claude Code: says which tasks of a list in
 * the team folder are left. Runs without VS Code and uses no network. In the project it changes
 * only what the project's own ESLint can fix in the files that were changed since the list was
 * made. At DONE it writes what the source files contain next to the task list, so that CIMP can
 * later tell real changes from files that were only saved again. Before DONE it runs the tests
 * that load the changed files, and those that the list names as failing, on the target runtime.
 *
 *   node check.js <workspace> <task file> <CIMP storage> [<Node.js of the target>]
 *
 * The task file is a full path. The files next to it belong to the same task list.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { ParserSyntaxChecker } from "./codemod/ParserSyntaxChecker";
import { readRuleModule } from "./codemod/readRuleModule";
import { checkEvidence } from "./codemod/fixEvidence";
import { SourceCodeAnalyzer } from "./codemod/SourceCodeAnalyzer";
import { checkTasks, type TaskCheck } from "./core/handoff/checkTasks";
import { doneFile, fingerprint, LEARNED_FILE, readTaskFile, shownPath, type DoneSnapshot } from "./core/handoff/answers";
import { replaceFile } from "./utils/atomicFile";
import { CHECK_FILE, readTestFiles } from "./core/handoff/claudeTasks";
import { owningPackage } from "./core/project-discovery/packageOwnership";
import { parseManifest } from "./configuration/runtime-config/packageJson";
import type { ProjectMetadata } from "./models/projectMetadata";
import { asRecord, unique } from "./utils/guards";
import { runProcess, type ProcessRunner } from "./validation/processRunner";
import { findTestRunner, MAX_TEST_FILES, relatedTests, runTests } from "./validation/relatedTests";
import { fixFiles, lintPackages } from "./validation/lintPackages";
import { ProjectDiscovery } from "./core/project-discovery/ProjectDiscovery";
import { WorkspaceAccessError, WorkspaceReader } from "./core/workspace/WorkspaceReader";
import { ImportedPackStore } from "./rules/imported/ImportedPackStore";
import { KnowledgeBase } from "./rules/imported/KnowledgeBase";
import { loadKnowledge } from "./rules/loader/rulePackLoader";

const MAX_LINT = 15;
const MAX_TESTS = 15;

export async function check(
  workspace: string,
  taskFile: string,
  storage: string,
  rules: string,
  /** The Node.js of the target version. Without it, tests do not run, because a pass on another version says nothing. */
  testRuntime?: string,
  run: ProcessRunner = runProcess,
): Promise<TaskCheck> {
  const folder = path.dirname(path.resolve(taskFile));
  const tasks = await readFile(path.join(folder, path.basename(taskFile)), "utf8");
  const logger = { log: (): void => undefined };
  const knowledge = new KnowledgeBase(
    await loadKnowledge(rules),
    new ImportedPackStore(storage, logger),
    {
      readModule: async (...request) => readRuleModule(...request),
      verify: async (imported) => void new SourceCodeAnalyzer(imported),
      checkEvidence: async (rule) => checkEvidence(rule),
    },
    logger,
  );
  await knowledge.load();
  const { registry } = knowledge;
  const files = await WorkspaceReader.open(workspace);
  const metadata = await new ProjectDiscovery().discover(files);
  const { sourceFiles } = metadata.files;
  const { mtimeMs: created } = await stat(path.join(folder, CHECK_FILE));

  // What ESLint can fix in the files that were fixed is fixed first; the rest is reported below.
  const changed: string[] = [];
  for (const file of sourceFiles) {
    if ((await modifiedAt(path.join(files.root, file))) > created) {
      changed.push(file);
    }
  }
  if (changed.length > 0) {
    await fixFiles(files.root, metadata.analyzedPackages, changed);
  }
  const { usages, links } = await new SourceCodeAnalyzer(registry.sourceRules).analyze(files, sourceFiles);

  // Files that were edited since the list was created must still be valid.
  const syntax = new ParserSyntaxChecker();
  const problems: string[] = [];
  for (const file of sourceFiles) {
    try {
      if ((await stat(path.join(files.root, file))).mtimeMs > created) {
        const error = await syntax.findError(file, await files.readText(file));
        if (error) {
          problems.push(`SYNTAX ERROR ${file}:${error.line}`);
        }
      }
    } catch (error) {
      // Secret and very large files are not read here either.
      if (!(error instanceof WorkspaceAccessError)) {
        throw error;
      }
    }
  }
  // After every fix, lint as validation does, so that DONE means that the lint check passes.
  const errors = await lintPackages(files.root, metadata.analyzedPackages);
  for (const { file, line, rule } of errors.slice(0, MAX_LINT)) {
    problems.push(`LINT ${file}:${line} ${rule}`);
  }
  if (errors.length > MAX_LINT) {
    problems.push(`LINT and ${errors.length - MAX_LINT} more errors`);
  }
  const learned = await readTaskFile(folder, LEARNED_FILE);
  let covered: ReadonlySet<string> = new Set();
  if (learned !== undefined) {
    const result = await knowledge.learn(learned);
    ({ covered } = result);
    for (const { lesson, reason } of result.problems) {
      problems.push(`LESSON ${lesson} in ${LEARNED_FILE}: ${reason}`);
    }
  }
  const sourceRulesFor = (ruleId: string): ReturnType<typeof registry.sourceRulesFor> => registry.sourceRulesFor(ruleId);
  let result = checkTasks(tasks, usages, sourceRulesFor, problems, covered, shownPath(folder));
  // Tests are slow, so they run once, when everything else is finished.
  if (result.done) {
    const tests = unique([...readTestFiles(tasks), ...relatedTests(changed, links)]).filter((file) => sourceFiles.includes(file));
    const outcome = await testChanged(files.root, metadata, tests, testRuntime, run);
    if (outcome.failed.length > 0) {
      result = checkTasks(tasks, usages, sourceRulesFor, outcome.failed, covered, shownPath(folder));
    } else if (outcome.note !== undefined) {
      result = { ...result, output: `${result.output} ${outcome.note}` };
    }
  }
  if (result.done) {
    const snapshot: Record<string, string> = {};
    for (const file of sourceFiles) {
      const content = await fingerprint(path.join(files.root, file));
      if (content !== undefined) {
        snapshot[file] = content;
      }
    }
    const document: DoneSnapshot = { files: snapshot };
    await replaceFile(path.join(folder, doneFile(path.basename(taskFile))), Buffer.from(`${JSON.stringify(document)}
`), { mode: 0o664 });
  }
  return result;
}

async function main([workspace, taskFile, storage, testRuntime]: readonly string[]): Promise<void> {
  if (workspace === undefined || taskFile === undefined || storage === undefined) {
    throw new Error("Usage: node check.js <workspace> <task file> <CIMP storage> [<Node.js of the target>]");
  }
  const rules = path.join(__dirname, "..", "migration-rules", "node");
  const { done, output } = await check(workspace, taskFile, storage, rules, testRuntime || undefined);
  console.log(output);
  process.exitCode = done ? 0 : 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`The check failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exitCode = 2;
  });
}

/** 0 for a file that is gone or cannot be read. */
async function modifiedAt(file: string): Promise<number> {
  try {
    return (await stat(file)).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Runs the test files with the runner of their package. Returns a `TEST FAILED` line for each
 * failing file, with the command that shows why, or a note on what could not run.
 */
async function testChanged(
  root: string,
  metadata: ProjectMetadata,
  tests: readonly string[],
  runtime: string | undefined,
  run: ProcessRunner,
): Promise<{ readonly failed: readonly string[]; readonly note?: string }> {
  if (tests.length === 0) {
    return { failed: [] };
  }
  if (runtime === undefined) {
    return { failed: [], note: `The ${tests.length} tests of the changed files did not run, because the target Node.js is not installed. Run them yourself.` };
  }
  const byPackage = new Map<string, string[]>();
  for (const file of tests.slice(0, MAX_TEST_FILES)) {
    const owner = owningPackage(file, metadata.analyzedPackages);
    byPackage.set(owner, [...(byPackage.get(owner) ?? []), file]);
  }
  const failed: string[] = [];
  const skipped: string[] = [];
  for (const [directory, files] of byPackage) {
    const runner = await findTestRunner(root, directory, await testScript(root, directory));
    if (!runner) {
      skipped.push(directory || "the root");
      continue;
    }
    const result = await runTests({ root, directory, files, runner, executable: runtime, run });
    const where = directory === "" ? "" : ` in ${directory}`;
    for (const file of result.failed) {
      const own = path.posix.relative(directory, file);
      failed.push(`TEST FAILED ${file}${result.problem === "timeout" ? " (stopped after 15 minutes)" : ""}. See why${where}: ${runner.command.replace(/<files?>/, own)}`);
    }
  }
  return {
    failed: failed.length > MAX_TESTS ? [...failed.slice(0, MAX_TESTS), `TEST FAILED and ${failed.length - MAX_TESTS} more files`] : failed,
    ...(skipped.length > 0
      ? { note: `Tests were not run in ${skipped.join(", ")}: CIMP found no Jest, Vitest, Mocha or node --test there. Run npm test yourself.` }
      : {}),
  };
}

async function testScript(root: string, directory: string): Promise<string | undefined> {
  try {
    const { scripts } = parseManifest(await readFile(path.join(root, directory, "package.json"), "utf8"));
    const text = asRecord(scripts).test;
    return typeof text === "string" ? text : undefined;
  } catch {
    // A package without a readable package.json uses the runner that is installed.
    return undefined;
  }
}
