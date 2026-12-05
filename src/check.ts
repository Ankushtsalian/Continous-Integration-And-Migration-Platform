/**
 * A small program for assistants such as Claude Code: says which tasks of a list in
 * the team folder are left. Runs without VS Code and uses no network. In the project it changes
 * only what the project's own ESLint can fix in the files that were changed since the list was
 * made. At DONE it writes what the source files contain next to the task list, so that CIMP can
 * later tell real changes from files that were only saved again.
 *
 *   node check.js <workspace> <task file> <CIMP storage>
 *
 * The task file is a full path. The files next to it belong to the same task list.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { ParserSyntaxChecker } from "./codemod/ParserSyntaxChecker";
import { readRuleModule } from "./codemod/readRuleModule";
import { testExample } from "./codemod/testExample";
import { SourceCodeAnalyzer } from "./codemod/SourceCodeAnalyzer";
import { checkTasks, type TaskCheck } from "./core/handoff/checkTasks";
import { doneFile, fingerprint, LEARNED_FILE, readTaskFile, shownPath, type DoneSnapshot } from "./core/handoff/answers";
import { replaceFile } from "./utils/atomicFile";
import { CHECK_FILE } from "./core/handoff/claudeTasks";
import { fixFiles, lintPackages } from "./validation/lintPackages";
import { ProjectDiscovery } from "./core/project-discovery/ProjectDiscovery";
import { WorkspaceAccessError, WorkspaceReader } from "./core/workspace/WorkspaceReader";
import { ImportedPackStore } from "./rules/imported/ImportedPackStore";
import { KnowledgeBase } from "./rules/imported/KnowledgeBase";
import { loadKnowledge } from "./rules/loader/rulePackLoader";

const MAX_LINT = 15;

export async function check(workspace: string, taskFile: string, storage: string, rules: string): Promise<TaskCheck> {
  const folder = path.dirname(path.resolve(taskFile));
  const tasks = await readFile(path.join(folder, path.basename(taskFile)), "utf8");
  const logger = { log: (): void => undefined };
  const knowledge = new KnowledgeBase(
    await loadKnowledge(rules),
    new ImportedPackStore(storage, logger),
    {
      readModule: async (...request) => readRuleModule(...request),
      verify: async (imported) => void new SourceCodeAnalyzer(imported),
      testExample,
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
  const { usages } = await new SourceCodeAnalyzer(registry.sourceRules).analyze(files, sourceFiles);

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
  const result = checkTasks(tasks, usages, (ruleId) => registry.sourceRulesFor(ruleId), problems, covered, shownPath(folder));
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

async function main([workspace, taskFile, storage]: readonly string[]): Promise<void> {
  if (workspace === undefined || taskFile === undefined || storage === undefined) {
    throw new Error("Usage: node check.js <workspace> <task file> <CIMP storage>");
  }
  const { done, output } = await check(workspace, taskFile, storage, path.join(__dirname, "..", "migration-rules", "node"));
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
