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
const { fixture, repositoryRoot } = require("../helpers.cjs");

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
  class EventEmitter {
    event = () => disposable;
    fire() {}
    dispose() {}
  }
  const log = () => {};
  const stub = {
    EventEmitter,
    ProgressLocation: {},
    Disposable: {},
    Uri: class Uri {
      static parse = (value) => ({ value });
      static file = (fsPath) => ({ scheme: "file", fsPath });
      static joinPath = (base, ...parts) => ({ scheme: "file", fsPath: path.join(base.fsPath, ...parts) });
    },
    commands: {
      registerCommand: (id, handler) => (commands.set(id, handler), disposable),
      executeCommand: async () => undefined,
    },
    window: {
      createOutputChannel: () => ({ info: log, warn: log, error: log, show: log, clear: log, append: log, appendLine: log, dispose: log }),
      showInformationMessage: async () => undefined,
      showWarningMessage: ask,
      createTreeView: () => disposable,
      withProgress: (_options, task) => task({ report: log }, { onCancellationRequested: log }),
      showErrorMessage: async (message) => void errors.push(message),
    },
    workspace: {
      isTrusted: true,
      textDocuments: [],
      workspaceFolders: [{ name: "fixture", uri: { scheme: "file", fsPath: workspace } }],
      registerTextDocumentContentProvider: () => disposable,
    },
  };
  return { stub, commands, errors, answers };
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
  const { stub, commands, errors, answers } = createVscodeStub(workspace);
  const load = Module._load;
  context.mock.method(Module, "_load", function (request, ...rest) {
    return request === "vscode" ? stub : load.call(this, request, ...rest);
  });

  const extension = require(bundlePath);
  const subscriptions = [];
  const api = await extension.activate({
    subscriptions,
    globalStorageUri: { fsPath: path.join(temporary, "storage") },
    asAbsolutePath: (relative) => path.join(repositoryRoot, relative),
  });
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
  assert.ok(api.getState().validation.results.some((item) => item.title === "Syntax of changed files" && item.status === "passed"));
  answers.push("Roll Back");
  await commands.get("cimp.rollbackMigration")({ runId: api.getState().runs[0].id });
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
  const allowed = ["vscode", "child_process", "crypto", "fs", "fs/promises", "os", "path", "perf_hooks", "util", "buffer", "process"];
  assert.deepEqual([...required].filter((name) => !allowed.includes(name)), []);
  assert.doesNotMatch(bundle, /\bfetch\s*\(|\bXMLHttpRequest\b|\bnew WebSocket\b/);
});
