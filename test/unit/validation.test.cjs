// Validation must never claim more than it checked.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { ParserSyntaxChecker } = require("../../out/codemod/ParserSyntaxChecker.js");
const { renderValidationReport } = require("../../out/core/reporting/validationReport.js");
const { parseNodeVersion } = require("../../out/core/version-management/nodeVersionParser.js");
const { ProjectValidator } = require("../../out/validation/ProjectValidator.js");
const { dependencyProblems, lintProblems, typeProblems } = require("../../out/validation/problems.js");
const { createEnvironment, runProcess } = require("../../out/validation/processRunner.js");
const { createSession, runtimes, temporaryWorkspace } = require("../helpers.cjs");

const CURRENT = process.versions.node;
const real = { runtimes: [{ version: parseNodeVersion(CURRENT), origin: "PATH", executable: process.execPath }], warnings: [] };
const byTitle = (state) => Object.fromEntries(state.validation.results.map((item) => [item.title, item]));
const statuses = (state) => Object.fromEntries(state.validation.results.map((item) => [item.title, item.status]));

async function open(context, files, { probe = real, target = CURRENT, run } = {}) {
  const root = await temporaryWorkspace(context, { ".nvmrc": "14.21.3\n", ...files });
  const { session, logs } = await createSession({
    storage: await temporaryWorkspace(context, {}),
    runtimeProbe: { probe: async () => probe },
    ...(run ? { validator: new ProjectValidator(new ParserSyntaxChecker(), run) } : {}),
  });
  await session.analyze(root);
  session.setTarget(target);
  return { root, session, logs };
}

test("real scripts run on the target runtime, and their exit codes decide", async (context) => {
  const { root, session, logs } = await open(context, {
    "package.json": JSON.stringify({
      scripts: {
        build: "node build.js",
        test: "node fail.js",
        "test:integration": "node never.js",
      },
    }),
    "build.js": "require('fs').writeFileSync('built.txt', process.version + ' ' + process.env.npm_config_offline)",
    "fail.js": "console.log('do-not-leak'); process.exit(3)",
    "never.js": "require('fs').writeFileSync('never.txt', '')",
  });
  const checks = (await session.listValidationChecks()).filter((check) => check.selectable);
  assert.deepEqual(checks.map((check) => [check.id, check.command, check.recommended]), [
    ["build", "npm run build", true],
    ["test", "npm run test", true],
    ["integration", "npm run test:integration", false],
  ]);
  let output = "";
  const state = await session.validate(["build", "test"], { onOutput: (text) => (output += text) });
  assert.equal(statuses(state)["Target runtime"], "passed");
  assert.equal(statuses(state).Build, "passed");
  assert.equal(statuses(state).Tests, "failed");
  assert.deepEqual([byTitle(state)["Integration tests"].status, byTitle(state)["Integration tests"].detail], ["manual", "You did not select this check."]);
  assert.equal(await fs.readFile(path.join(root, "built.txt"), "utf8"), `v${CURRENT} true`);
  await assert.rejects(fs.stat(path.join(root, "never.txt")), { code: "ENOENT" });
  // The developer sees tool output, but it is not kept.
  assert.match(output, /do-not-leak/);
  assert.doesNotMatch(JSON.stringify([state, logs]) + renderValidationReport(state), /do-not-leak/);
});

test("the scripts of each package run in its own folder", async (context) => {
  const write = "require('fs').writeFileSync('ran.txt', '')";
  const { root, session } = await open(context, {
    "backend/package.json": JSON.stringify({ scripts: { test: "node run.js" } }),
    "backend/run.js": write,
    "frontend/package.json": JSON.stringify({ scripts: { test: "node fail.js", build: "node run.js" } }),
    "frontend/run.js": write,
    "frontend/fail.js": "process.exit(2)",
  });
  const checks = (await session.listValidationChecks()).filter((check) => check.selectable);
  assert.deepEqual(checks.map((check) => check.title), ["Build (frontend)", "Tests (backend)", "Tests (frontend)"]);
  const state = await session.validate(checks.map((check) => check.id));
  assert.equal(statuses(state)["Tests (backend)"], "passed");
  assert.equal(statuses(state)["Tests (frontend)"], "failed");
  assert.equal(statuses(state)["Build (frontend)"], "passed");
  await fs.stat(path.join(root, "backend/ran.txt"));
  await fs.stat(path.join(root, "frontend/ran.txt"));
});

test("without the target runtime, nothing that needs it passes or runs", async (context) => {
  const commands = [];
  const { session } = await open(
    context,
    { "package.json": JSON.stringify({ scripts: { build: "x", test: "y" } }) },
    { probe: runtimes("18.20.0"), target: "22.15.0", run: async (request) => (commands.push(request), { exitCode: 0, stdout: "" }) },
  );
  const state = await session.validate(["build", "test", "runtime"]);
  for (const title of ["Target runtime", "Build", "Tests"]) {
    assert.equal(byTitle(state)[title].status, "not-available", title);
    assert.match(byTitle(state)[title].detail, /22\.15\.0 is not installed/);
  }
  assert.deepEqual(commands, []);
  assert.equal(state.validation.runtime, undefined);
  assert.match(renderValidationReport(state), /not installed, so nothing was verified on it/);
});

test("static tools may use another runtime, and say so", async (context) => {
  const { session } = await open(
    context,
    {
      "package.json": JSON.stringify({ devDependencies: { typescript: "5", eslint: "9" } }),
      "tsconfig.json": "{}",
      "node_modules/typescript/bin/tsc": "",
      "node_modules/eslint/bin/eslint.js": "",
    },
    {
      probe: runtimes("18.20.0"),
      target: "22.15.0",
      run: async ({ args }) =>
        args[0].endsWith("tsc")
          ? { exitCode: 2, stdout: "a.ts(1,1): error" }
          : { exitCode: 0, stdout: JSON.stringify([{ errorCount: 0, warningCount: 2, source: "do-not-leak" }]) },
    },
  );
  const state = await session.validate(["types", "lint"]);
  assert.equal(byTitle(state)["Type check"].status, "failed");
  assert.match(byTitle(state)["Type check"].detail, /18\.20\.0, which is not the target version/);
  assert.deepEqual([byTitle(state).Lint.status, /0 errors and 2 warnings/.test(byTitle(state).Lint.detail)], ["warning", true]);
  assert.doesNotMatch(JSON.stringify(state.validation), /do-not-leak/);
});

test("a broken tool is a failure and never a pass", async (context) => {
  const files = {
    "package.json": JSON.stringify({ devDependencies: { eslint: "9" }, scripts: { test: 'echo "Error: no test specified" && exit 1', build: "b" } }),
    "package-lock.json": '{ "lockfileVersion": 3, "packages": {} }',
    "node_modules/eslint/bin/eslint.js": "",
  };
  const results = [{ exitCode: 2, stdout: "" }, { exitCode: 0, stdout: "not json" }, { problem: "timeout", stdout: "" }, { problem: "not-started", stdout: "" }, { stdout: "" }];
  for (const result of results) {
    const { session } = await open(context, files, { run: async () => result });
    const state = await session.validate(["lint", "dependencies"]);
    assert.equal(statuses(state).Lint, "failed", JSON.stringify(result));
    assert.equal(statuses(state)["Target runtime"], "failed");
    assert.equal(statuses(state).Tests, "not-available", "npm's placeholder is not a test");
  }
});

test("tools outside the workspace are not used", async (context) => {
  const outside = await temporaryWorkspace(context, { "typescript/bin/tsc": "" });
  const root = await temporaryWorkspace(context, { "package.json": '{ "devDependencies": { "typescript": "5" } }', "tsconfig.json": "{}", ".nvmrc": "14.21.3" });
  await fs.symlink(outside, path.join(root, "node_modules"), "junction");
  const { session } = await createSession({ runtimeProbe: { probe: async () => real } });
  await session.analyze(root);
  session.setTarget(CURRENT);
  const state = await session.validate(["types"]);
  assert.equal(statuses(state)["Type check"], "not-available");
});

test("API and syntax checks follow the code", async (context) => {
  const { root, session } = await open(context, {
    "package.json": "{}",
    "src/a.js": "require('util').isBoolean(x);\n",
    "src/page.js": "module.exports = () => <p>text</p>;\n",
  });
  assert.equal(statuses(await session.validate([]))["Deprecated and removed APIs"], "failed");
  assert.equal(statuses(session.state)["Syntax of source files"], "warning", "Node.js cannot run JSX, but the file is not wrong");
  assert.match(byTitle(session.state)["Syntax of source files"].detail, /normal for files with JSX.*src\/page\.js/);
  await fs.rm(path.join(root, "src/page.js"));
  await session.analyze(root);
  const [id] = session.state.codeChanges.map(({ change }) => change.id);
  session.decide([id], "approved");
  await session.applyApproved([id]);
  assert.equal(session.state.validation, undefined, "an old report does not describe changed files");
  const state = await session.validate([]);
  assert.equal(statuses(state)["Deprecated and removed APIs"], "passed");
  assert.equal(statuses(state)["Syntax of source files"], "passed");
  assert.match(byTitle(state)["Syntax of source files"].detail, new RegExp(`1 of them also by Node\\.js ${CURRENT.replaceAll(".", "\\.")}`));
  await fs.writeFile(path.join(root, "src/a.js"), "const = 1;\n");
  assert.equal(statuses(await session.validate([]))["Syntax of source files"], "failed");
});

test("a validation can be cancelled, and blocks changes while it runs", async (context) => {
  const { root, session } = await open(context, {
    "package.json": JSON.stringify({ scripts: { build: "node wait.js" } }),
    "wait.js": "require('fs').writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000)",
  });
  const controller = new AbortController();
  const running = session.validate(["build"], { signal: controller.signal });
  let pid;
  while (!pid) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    pid = Number(await fs.readFile(path.join(root, "pid.txt"), "utf8").catch(() => ""));
  }
  await assert.rejects(session.analyze(root), /validation is running/);
  await assert.rejects(session.validate([]), /validation is running/);
  controller.abort();
  await assert.rejects(running, { name: "AbortError" });
  await assert.doesNotReject(async () => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        process.kill(pid, 0);
      } catch {
        return;
      }
      assert.ok(attempt < 100, "the script that npm started was ended too");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
  await session.analyze(root);
});

test("a process that takes too long is stopped", async () => {
  const result = await runProcess({ executable: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], cwd: __dirname, timeoutMs: 300 });
  assert.equal(result.problem, "timeout");
  assert.equal(result.exitCode, undefined);
  const missing = await runProcess({ executable: path.join(__dirname, "missing"), args: [], cwd: __dirname, timeoutMs: 300 });
  assert.equal(missing.problem, "not-started");
});

test("tools get an offline environment with the chosen runtime first", () => {
  const executable = path.resolve("/opt/node/bin/node");
  const env = createEnvironment(executable, { Path: "/usr/bin", NODE_OPTIONS: "--require x", VSCODE_PID: "1", ELECTRON_RUN_AS_NODE: "1", HOME: "/h" });
  assert.deepEqual(Object.keys(env).filter((name) => /^(?:path|node_options|vscode.*|electron.*)$/i.test(name)), ["PATH"]);
  assert.equal(env.PATH, [path.dirname(executable), "/usr/bin"].join(path.delimiter));
  assert.deepEqual([env.HOME, env.npm_config_offline, env.npm_config_yes, env.COREPACK_ENABLE_NETWORK], ["/h", "true", "false", "0"]);
});

test("problems name places and codes, and never messages or addresses", () => {
  const types = "src/a.ts(3,7): error TS2322: Type 'do-not-leak' is wrong.\n  more\n../other/b.ts(1,1): error TS1: x\nerror TS18003: none\n";
  assert.deepEqual(typeProblems(types, "app"), [
    { code: "TS2322", file: "app/src/a.ts", line: 3 },
    { code: "TS1", file: "other/b.ts", line: 1 },
  ]);
  assert.equal(typeProblems(types, "").length, 1, "files outside the workspace are left out");

  const root = path.resolve("project");
  const report = [
    { filePath: path.join(root, "a.js"), messages: [{ ruleId: "no-undef", line: 2, message: "do-not-leak" }, { ruleId: null, line: 1, message: "do-not-leak" }] },
    { filePath: path.resolve("elsewhere.js"), messages: [{ ruleId: "x", line: 1 }] },
  ];
  assert.deepEqual(lintProblems(report, root, ""), [
    { code: "no-undef", file: "a.js", line: 2 },
    { code: "syntax or configuration", file: "a.js", line: 1 },
  ]);

  assert.deepEqual(
    dependencyProblems([
      "missing: left-pad@^1.3.0, required by app@1.0.0",
      "invalid: @acme/client@2.0.0 /home/someone/app/node_modules/@acme/client",
      "missing: private@git+https://user:do-not-leak@git.example/private.git, required by app@1.0.0",
      "something else",
    ]).map((problem) => problem.code),
    ["left-pad@^1.3.0 (missing)", "@acme/client@2.0.0 (invalid)", "private (missing)"],
  );
});
