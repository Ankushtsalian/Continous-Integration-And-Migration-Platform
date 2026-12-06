const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const dns = require("node:dns");
const fs = require("node:fs");
const http = require("node:http");
const http2 = require("node:http2");
const https = require("node:https");
const Module = require("node:module");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const tls = require("node:tls");
const { test } = require("node:test");
const packageJson = require("../../package.json");
const { createPack, fixture, repositoryRoot } = require("../helpers.cjs");

const bundlePath = path.join(repositoryRoot, "dist", "extension.js");

/** Makes every in-process route to the network throw, and records each attempt. */
function blockNetwork(context) {
  const attempts = [];
  const deny = (name) =>
    function denied() {
      attempts.push(name);
      throw new Error(`Network access attempted: ${name}`);
    };
  const targets = [
    [globalThis, "fetch"],
    [globalThis, "WebSocket"],
    [net.Socket.prototype, "connect"],
    [net, "connect"],
    [net, "createConnection"],
    [tls, "connect"],
    [http, "request"],
    [http, "get"],
    [https, "request"],
    [https, "get"],
    [http2, "connect"],
    [dgram, "createSocket"],
    [dns, "lookup"],
    [dns, "resolve"],
    [dns.promises, "lookup"],
    [dns.promises, "resolve"],
  ];
  for (const [target, key] of targets) {
    if (typeof target[key] === "function") {
      context.mock.method(target, key, deny(key));
    }
  }
  return attempts;
}

/** The smallest `vscode` stand-in that lets the real bundle activate and run. */
function createVscodeStub(workspace) {
  const commands = new Map();
  const errors = [];
  /** What the user clicks next. Without an entry, a message is dismissed. */
  const answers = [];
  const ask = async () => answers.shift();
  const disposable = { dispose() {} };
  const webview = { cspSource: "csp", messages: [], receive: undefined };
  class EventEmitter {
    event = () => disposable;
    fire() {}
    dispose() {}
  }
  const log = () => {};
  const stub = {
    CodeActionKind: { QuickFix: {}, SourceFixAll: { append: () => ({}) } },
    DiagnosticSeverity: {},
    languages: {
      createDiagnosticCollection: () => ({ set() {}, delete() {}, dispose() {} }),
      registerCodeActionsProvider: () => disposable,
    },
    EventEmitter,
    ProgressLocation: {},
    ViewColumn: {},
    Disposable: {},
    Uri: class Uri {
      static parse = (value) => ({ value });
      static file = (fsPath) => ({ scheme: "file", fsPath });
      static joinPath = (base, ...parts) => ({ scheme: "file", fsPath: path.join(base.fsPath, ...parts) });
    },
    commands: {
      registerCommand: (id, handler) => (commands.set(id, handler), disposable),
      executeCommand: async (id, ...args) => commands.get(id)?.(...args),
    },
    window: {
      createOutputChannel: () => ({ info: log, warn: log, error: log, show: log, clear: log, append: log, appendLine: log, dispose: log }),
      showInformationMessage: async (_message, options) => (options?.modal ? answers.shift() : undefined),
      createWebviewPanel: () => ({
        reveal: log,
        dispose: log,
        onDidDispose: () => disposable,
        webview: Object.assign(webview, {
          asWebviewUri: (uri) => uri.fsPath,
          onDidReceiveMessage: (listener) => ((webview.receive = listener), disposable),
          postMessage: async (message) => webview.messages.push(message),
        }),
      }),
      showWarningMessage: ask,
      createTreeView: () => disposable,
      withProgress: (_options, task) => task({ report: log }, { onCancellationRequested: log }),
      showErrorMessage: async (message) => void errors.push(message),
      onDidChangeWindowState: () => disposable,
    },
    workspace: {
      isTrusted: true,
      textDocuments: [],
      onDidOpenTextDocument: () => disposable,
      onDidChangeTextDocument: () => disposable,
      onDidCloseTextDocument: () => disposable,
      onDidChangeConfiguration: () => disposable,
      getConfiguration: () => ({ get: () => undefined }),
      workspaceFolders: [{ name: "fixture", uri: { scheme: "file", fsPath: workspace } }],
      createFileSystemWatcher: () => ({ onDidCreate: () => disposable, onDidChange: () => disposable, dispose() {} }), registerTextDocumentContentProvider: () => disposable,
    },
  };
  return { stub, commands, errors, answers, webview };
}

function snapshot(root) {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
    .map((file) => [file, fs.readFileSync(file, "utf8"), fs.statSync(file).mtimeMs]);
}

test("the network guard detects an attempt", async (context) => {
  const attempts = blockNetwork(context);
  assert.throws(() => http.get("http://127.0.0.1:9"), /Network access attempted/);
  assert.throws(() => new net.Socket().connect(9, "127.0.0.1"), /Network access attempted/);
  assert.deepEqual(attempts, ["get", "connect"]);
});

test("the shipped bundle migrates, validates and rolls back a project with the network blocked", async (context) => {
  const attempts = blockNetwork(context);
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cimp-offline-")));
  context.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const workspace = path.join(temporary, "project");
  fs.cpSync(fixture("consistent-node14"), workspace, { recursive: true });
  const before = snapshot(workspace);
  const { stub, commands, errors, answers, webview } = createVscodeStub(workspace);
  const load = Module._load;
  context.mock.method(Module, "_load", function (request, ...rest) {
    return request === "vscode" ? stub : load.call(this, request, ...rest);
  });

  const extension = require(bundlePath);
  const subscriptions = [];
  const api = await extension.activate({
    subscriptions,
    extensionUri: { fsPath: repositoryRoot },
    globalStorageUri: { fsPath: path.join(temporary, "storage") },
    asAbsolutePath: (relative) => path.join(repositoryRoot, relative),
  });
  // The dashboard can run only its own list of commands.
  commands.get("cimp.openDashboard")();
  const page = () => Object.assign({}, ...webview.messages.map((message) => message.sections));
  await webview.receive({ action: "ready" });
  assert.match(page().header, /Analyze workspace/);
  for (const message of ["x", null, {}, { action: "cimp.analyzeWorkspace" }, { action: "constructor" }, { action: "__proto__" }]) {
    await webview.receive(message);
  }
  assert.equal(api.getState(), undefined);
  await webview.receive({ action: "analyze", argument: null });
  await webview.receive({ action: "setTarget", argument: "20" });
  assert.equal(api.getState().target.version.text, "20");

  // A pack that is written in TypeScript is read by the bundled parser, and not run.
  const pack = path.join(temporary, "acme.ts");
  const rule = { ...createPack("acme", [{ id: "acme-rule" }]) };
  fs.writeFileSync(pack, `const pack = ${JSON.stringify(rule)};\nexport default pack;\n`);
  await commands.get("cimp.importRulePacks")([pack]);
  assert.equal(fs.existsSync(path.join(temporary, "storage", "rule-packs")), false, "a dismissed dialog imports nothing");
  answers.push("Import");
  await commands.get("cimp.importRulePacks")([pack]);
  const hasRule = () => JSON.stringify(api.getState().planning).includes('"acme-rule"');
  assert.ok(hasRule());
  await commands.get("cimp.removeRulePack")("acme");
  assert.ok(!hasRule());

  await commands.get("cimp.analyzeWorkspace")();
  await commands.get("cimp.selectTargetVersion")("22.15.0");

  assert.deepEqual(errors, []);
  const state = api.getState();
  assert.equal(state.source.version.text, "14.21.3");
  assert.equal(state.target.version.text, "22.15.0");
  await commands.get("cimp.selectTargetVersion")("24.0.0");
  const changeIds = api.getState().codeChanges.map(({ change }) => change.id);
  assert.equal(changeIds.length, 2, "the bundled parser found the old API calls");
  await commands.get("cimp.approveChange")({ changeIds });
  assert.ok(api.getState().codeChanges.every(({ decision }) => decision === "approved"));
  const unchanged = snapshot(workspace);
  assert.deepEqual(unchanged, before, "analysis and approval change no file");
  await commands.get("cimp.applyApprovedChanges")();
  assert.deepEqual(snapshot(workspace), before, "dismissing the confirmation changes no file");
  answers.push("Apply");
  await commands.get("cimp.applyApprovedChanges")();
  assert.match(fs.readFileSync(path.join(workspace, "src/legacy.js"), "utf8"), /typeof value === 'boolean'/);
  await commands.get("cimp.validateProject")([]);
  assert.ok(api.getState().validation.results.some((item) => item.title === "Syntax of source files" && item.status === "passed"));
  answers.push("Roll Back");
  await commands.get("cimp.rollbackMigration")({ runId: api.getState().runs[0].id });
  answers.push(undefined);
  await commands.get("cimp.deleteMigration")({ runId: api.getState().runs[0].id });
  assert.equal(api.getState().runs.length, 1);
  answers.push("Delete");
  await commands.get("cimp.deleteMigration")({ runId: api.getState().runs[0].id });
  assert.deepEqual(api.getState().runs, []);
  assert.deepEqual(errors, []);
  subscriptions.forEach((item) => item.dispose());
  extension.deactivate();

  assert.deepEqual(attempts, []);
  const content = (files) => files.map(([file, text]) => [file, text]);
  assert.deepEqual(content(snapshot(workspace)), content(before));
});

test("the bundle is self-contained and loads no network module", () => {
  assert.equal(packageJson.dependencies, undefined, "runtime libraries must be bundled");
  const bundle = fs.readFileSync(bundlePath, "utf8");
  const required = new Set([...bundle.matchAll(/\brequire\("([^"]+)"\)/g)].map((match) => match[1].replace(/^node:/, "")));
  const allowed = ["vscode", "child_process", "crypto", "fs", "fs/promises", "module", "os", "path", "perf_hooks", "util", "buffer", "process"];
  assert.deepEqual([...required].filter((name) => !allowed.includes(name)), []);
  assert.doesNotMatch(bundle, /\bfetch\s*\(|\bXMLHttpRequest\b|\bnew WebSocket\b/);
});

test("npm commands are typed into a terminal for each package and never started", async (context) => {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cimp-terminal-")));
  context.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const workspace = path.join(temporary, "project");
  for (const name of ["backend", "frontend"]) {
    fs.mkdirSync(path.join(workspace, name), { recursive: true });
    fs.writeFileSync(path.join(workspace, name, "package.json"), "{}");
  }
  fs.writeFileSync(path.join(workspace, "backend/package-lock.json"), '{"lockfileVersion":1,"dependencies":{"a":{"version":"1.0.0"}}}');
  fs.writeFileSync(path.join(workspace, "frontend/package-lock.json"), '{"lockfileVersion":3,"packages":{}}');
  const { stub, commands, errors } = createVscodeStub(workspace);
  const typed = [];
  stub.window.createTerminal = ({ cwd }) => ({
    show() {},
    sendText: (text, execute) => typed.push([path.basename(cwd.fsPath), text, execute]),
  });
  const load = Module._load;
  context.mock.method(Module, "_load", function (request, ...rest) {
    return request === "vscode" ? stub : load.call(this, request, ...rest);
  });
  delete require.cache[bundlePath];
  const subscriptions = [];
  await require(bundlePath).activate({
    subscriptions,
    extensionUri: { fsPath: repositoryRoot },
    globalStorageUri: { fsPath: path.join(temporary, "storage") },
    asAbsolutePath: (relative) => path.join(repositoryRoot, relative),
  });
  await commands.get("cimp.analyzeWorkspace")();
  await commands.get("cimp.preparePackageTask")("install");
  assert.deepEqual(typed, [["backend", "npm install", false]]);
  typed.length = 0;
  await commands.get("cimp.preparePackageTask")("rebuild");
  assert.deepEqual(typed, [["backend", "npm rebuild", false], ["frontend", "npm rebuild", false]]);
  typed.length = 0;
  await commands.get("cimp.preparePackageTask")("rm -rf /");
  assert.deepEqual(typed, [["backend", "npm install", false]], "only fixed commands are possible");
  assert.deepEqual(errors, []);
  subscriptions.forEach((item) => item.dispose());
});

test("auto-fix changes one finding or everything, of every risk, after one confirmation", async (context) => {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cimp-autofix-")));
  context.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const workspace = path.join(temporary, "project");
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "package.json"), '{"name":"x"}');
  fs.writeFileSync(path.join(workspace, ".nvmrc"), "14.21.3\n");
  const code = "const util = require('util');\nconst os = require('os');\nutil.isString(a);\nutil.isNull(b);\nos.hostname();\n";
  const file = path.join(workspace, "a.js");
  fs.writeFileSync(file, code);
  const { stub, commands, errors, answers } = createVscodeStub(workspace);
  const questions = [];
  stub.window.showWarningMessage = async (message, options) => (questions.push([message, options?.detail]), answers.shift());
  const load = Module._load;
  context.mock.method(Module, "_load", function (request, ...rest) {
    return request === "vscode" ? stub : load.call(this, request, ...rest);
  });
  delete require.cache[bundlePath];
  const subscriptions = [];
  const api = await require(bundlePath).activate({
    subscriptions,
    extensionUri: { fsPath: repositoryRoot },
    globalStorageUri: { fsPath: path.join(temporary, "storage") },
    asAbsolutePath: (relative) => path.join(repositoryRoot, relative),
  });
  const packs = [
    createPack("acme", [{ id: "acme-host", effectiveIn: ["20.0.0"], severity: "breaking", detection: { kind: "source-code", target: "x" } }]),
    {
      schemaVersion: 1, kind: "source-rule-pack", technology: "nodejs", id: "acme-code", title: "acme-code",
      rules: [{ id: "host", title: "Replace hostname", appliesTo: ["acme-host"], guidance: "x", patterns: [{ match: { kind: "member", module: "os", names: ["hostname"], use: "any" }, fix: { action: { kind: "rename", to: "machine" }, risk: "high", confidence: "high", availableSince: ["10.0.0"] } }], examples: [{ before: "const os = require('os');\nos.hostname();\n", after: "const os = require('os');\nos.machine();\n" }] }],
    },
  ].map((pack) => {
    const name = path.join(temporary, `${pack.id}.json`);
    fs.writeFileSync(name, JSON.stringify(pack));
    return name;
  });
  answers.push("Import");
  await commands.get("cimp.importRulePacks")(packs);
  await commands.get("cimp.analyzeWorkspace")();
  await commands.get("cimp.selectTargetVersion")("24");
  const all = () => [...api.getState().codeChanges, ...api.getState().configurationChanges];
  assert.equal(all().length, 4);

  const one = all().find(({ change }) => /isString/.test(change.title)).change.id;
  await commands.get("cimp.autoFix")({ changeIds: [one] });
  assert.equal(fs.readFileSync(file, "utf8"), code, "a dismissed dialog changes nothing");
  assert.ok(all().every((item) => item.decision === "pending"));
  answers.push("Fix Now");
  await commands.get("cimp.autoFix")({ changeIds: [one] });
  assert.match(fs.readFileSync(file, "utf8"), /typeof a === 'string'[\s\S]*util\.isNull\(b\)/);

  await commands.get("cimp.autoFix")({ changeIds: ["unknown"] });
  questions.length = 0;
  answers.push("Fix Now");
  await commands.get("cimp.autoFix")();
  assert.equal(questions.length, 1, "one question for everything");
  assert.match(questions[0][1], /High risk, check these afterwards:\nReplace hostname, a\.js:5/);
  assert.match(fs.readFileSync(file, "utf8"), /b === null[\s\S]*os\.machine\(\)/);
  assert.equal(fs.readFileSync(path.join(workspace, ".nvmrc"), "utf8"), "24\n");
  assert.deepEqual(all(), []);

  for (const run of [...api.getState().runs]) {
    answers.push("Roll Back");
    await commands.get("cimp.rollbackMigration")({ runId: run.id });
  }
  assert.equal(fs.readFileSync(file, "utf8"), code);
  assert.deepEqual(errors, []);
  subscriptions.forEach((item) => item.dispose());
});
