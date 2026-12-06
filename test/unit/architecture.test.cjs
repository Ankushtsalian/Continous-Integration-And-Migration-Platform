const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const packageJson = require("../../package.json");
const { repositoryRoot } = require("../helpers.cjs");

const sourceRoot = path.join(repositoryRoot, "src");
const sources = fs
  .readdirSync(sourceRoot, { recursive: true })
  .map((name) => name.split(path.sep).join("/"))
  .filter((name) => name.endsWith(".ts"))
  .map((name) => {
    const text = fs.readFileSync(path.join(sourceRoot, name), "utf8");
    const imports = [...text.matchAll(/(?:from|import|require)\s*\(?\s*"([^"]+)"/g)].map((match) => match[1]);
    return { name, text, imports };
  });

const VSCODE_LAYERS = /^(?:extension\.ts$|commands\/|providers\/)/;

test("the core does not depend on VS Code or on UI code", () => {
  const core = sources.filter(({ name }) => !VSCODE_LAYERS.test(name));
  assert.ok(core.length > 10);
  for (const { name, imports } of core) {
    for (const specifier of imports) {
      assert.notEqual(specifier, "vscode", `${name} imports vscode`);
      assert.doesNotMatch(specifier, /\/(?:providers|commands)\//, `${name} imports UI code`);
    }
  }
});

test("there are no circular imports", () => {
  const graph = new Map(
    sources.map(({ name, imports }) => [
      name,
      imports
        .filter((specifier) => specifier.startsWith("."))
        .map((specifier) => `${path.posix.join(path.posix.dirname(name), specifier)}.ts`),
    ]),
  );
  const finished = new Set();
  const visit = (name, trail) => {
    assert.ok(!trail.includes(name), `cycle: ${[...trail, name].join(" -> ")}`);
    assert.ok(graph.has(name), `unresolved import ${name}`);
    if (!finished.has(name)) {
      graph.get(name).forEach((next) => visit(next, [...trail, name]));
      finished.add(name);
    }
  };
  for (const name of graph.keys()) {
    visit(name, []);
  }
});

test("only approved modules can start processes or write files", () => {
  const users = (specifier) => sources.filter(({ imports }) => imports.some((item) => item.endsWith(specifier))).map(({ name }) => name).sort();
  // check.ts writes only next to the task list in the team folder, never into the project.
  assert.deepEqual(users("/atomicFile"), ["check.ts", "core/handoff/TaskFolder.ts", "core/workspace/WorkspaceWriter.ts", "rollback/SnapshotStore.ts", "rules/imported/ImportedPackStore.ts", "rules/imported/TeamFolder.ts"]);
  assert.deepEqual(users("/WorkspaceWriter"), ["core/migration-executor/MigrationExecutor.ts"]);
  for (const { name, text, imports } of sources) {
    if (imports.includes("node:child_process")) {
      // oneDriveFolders only reads the registry, where OneDrive notes the folders it synchronizes.
      assert.match(name, /^(?:core\/version-management\/SystemRuntimeProbe|validation\/processRunner|rules\/imported\/oneDriveFolders)\.ts$/);
    }
    if (imports.some((specifier) => /^(?:node:)?fs/.test(specifier)) && name !== "utils/atomicFile.ts") {
      // Storage outside the project. The task folder in the team folder goes through atomicFile.
      const writes = ["rollback/SnapshotStore.ts", "rules/imported/ImportedPackStore.ts"].includes(name) ? text.replaceAll("mkdir", "") : text;
      assert.doesNotMatch(writes, /\b(?:writeFile|appendFile|createWriteStream|unlink|rm|rmdir|mkdir|rename|copyFile|truncate)\b/, name);
    }
    // Quick Fixes edit the open editor, and only the developer starts them.
    const edits = name === "providers/editor/MigrationAssistant.ts" ? text.replaceAll("WorkspaceEdit", "") : text;
    assert.doesNotMatch(edits, /\bWorkspaceEdit\b|\bapplyEdit\b|\bworkspace\.fs\b|\bts\.sys\b/, name);
    if (imports.includes("typescript")) {
      assert.match(name, /^codemod\//, "only the codemod engine uses the parser");
    }
  }
});

test("every command is declared and registered", () => {
  const extension = sources.find(({ name }) => name === "extension.ts").text;
  const registered = [...extension.matchAll(/registerCommand\("([^"]+)"/g)].map((match) => match[1]);
  const declared = packageJson.contributes.commands.map((item) => item.command);
  assert.deepEqual(registered.sort(), declared.sort());
});
