/**
 * A small program for assistants such as Claude Code: says which tasks of a list in
 * the team folder are left. Runs without VS Code, reads only, and uses no network.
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
import { LEARNED_FILE, readTaskFile, shownPath } from "./core/handoff/answers";
import { CHECK_FILE } from "./core/handoff/claudeTasks";
import { ProjectDiscovery } from "./core/project-discovery/ProjectDiscovery";
import { WorkspaceAccessError, WorkspaceReader } from "./core/workspace/WorkspaceReader";
import { ImportedPackStore } from "./rules/imported/ImportedPackStore";
import { KnowledgeBase } from "./rules/imported/KnowledgeBase";
import { loadKnowledge } from "./rules/loader/rulePackLoader";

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
  const { sourceFiles } = (await new ProjectDiscovery().discover(files)).files;
  const { usages } = await new SourceCodeAnalyzer(registry.sourceRules).analyze(files, sourceFiles);

  // Files that were edited since the list was created must still be valid.
  const { mtimeMs: created } = await stat(path.join(folder, CHECK_FILE));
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
  const learned = await readTaskFile(folder, LEARNED_FILE);
  let covered: ReadonlySet<string> = new Set();
  if (learned !== undefined) {
    const result = await knowledge.learn(learned);
    ({ covered } = result);
    for (const { lesson, reason } of result.problems) {
      problems.push(`LESSON ${lesson} in ${LEARNED_FILE}: ${reason}`);
    }
  }
  return checkTasks(tasks, usages, (ruleId) => registry.sourceRulesFor(ruleId), problems, covered, shownPath(folder));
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
