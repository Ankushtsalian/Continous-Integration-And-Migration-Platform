const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { SystemRuntimeProbe } = require("../../out/core/version-management/SystemRuntimeProbe.js");
const { temporaryWorkspace } = require("../helpers.cjs");

const isWindows = process.platform === "win32";
const binary = isWindows ? "node.exe" : "node";
const managedBinary = isWindows ? "node.exe" : "bin/node";

function createProbe(root, pathEntries, env = {}) {
  const executed = [];
  const probe = new SystemRuntimeProbe({
    env: { PATH: pathEntries.join(path.delimiter), ...env },
    home: root,
    platform: process.platform,
    runVersion: async (executable) => {
      executed.push(executable);
      return "v20.11.1\n";
    },
  });
  return { probe, executed };
}

test("uses the first Node.js on PATH", async (context) => {
  const root = await temporaryWorkspace(context, { [`one/${binary}`]: "", [`two/${binary}`]: "" });
  const { probe, executed } = createProbe(root, [path.join(root, "empty"), path.join(root, "one"), path.join(root, "two")]);
  const { runtimes, warnings } = await probe.probe(path.join(root, "workspace"));
  assert.deepEqual(runtimes.map((runtime) => [runtime.version.text, runtime.origin]), [["20.11.1", "PATH"]]);
  assert.deepEqual(executed, [path.join(root, "one", binary)]);
  assert.deepEqual(warnings, []);
});

test("never runs an executable from the workspace, a shim folder or a relative PATH entry", async (context) => {
  const root = await temporaryWorkspace(context, {
    [`workspace/bin/${binary}`]: "",
    [`.asdf/shims/${binary}`]: "",
    [`Volta/${binary}`]: "",
  });
  const { probe, executed } = createProbe(root, [
    ".",
    path.join(root, "workspace", "bin"),
    path.join(root, ".asdf", "shims"),
    path.join(root, "Volta"),
  ]);
  const { runtimes, warnings } = await probe.probe(path.join(root, "workspace"));
  assert.deepEqual(executed, []);
  assert.deepEqual(runtimes, []);
  assert.match(warnings.join(), /inside the workspace/);
  assert.match(warnings.join(), /shim/);
});

test("finds version-manager installs without running them", async (context) => {
  const versions = isWindows ? "nvm" : "nvm/versions/node";
  const root = await temporaryWorkspace(context, {
    [`${versions}/v18.20.1/${managedBinary}`]: "",
    [`${versions}/v22.15.0/${managedBinary}`]: "",
    [`${versions}/v16.0.0/incomplete.txt`]: "",
    [`${versions}/alias/default`]: "",
  });
  const env = { [isWindows ? "NVM_HOME" : "NVM_DIR"]: path.join(root, "nvm") };
  const { probe, executed } = createProbe(root, [], env);
  const { runtimes } = await probe.probe(path.join(root, "workspace"));
  assert.deepEqual(runtimes.map((runtime) => runtime.version.text), ["22.15.0", "18.20.1"]);
  assert.deepEqual(executed, []);
});

test("a Node.js that cannot be run is reported, not ignored", async (context) => {
  const root = await temporaryWorkspace(context, { [`bin/${binary}`]: "" });
  const probe = new SystemRuntimeProbe({
    env: { PATH: path.join(root, "bin") },
    home: root,
    platform: process.platform,
    runVersion: async () => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    },
  });
  const { runtimes, warnings } = await probe.probe(path.join(root, "workspace"));
  assert.deepEqual(runtimes, []);
  assert.match(warnings.join(), /could not be run \(EACCES\)/);
});

test("the real probe identifies the Node.js on this machine", async (context) => {
  const root = await temporaryWorkspace(context, {});
  const { runtimes } = await new SystemRuntimeProbe().probe(root);
  if (runtimes.length === 0) {
    context.skip("No directly runnable Node.js is on PATH.");
    return;
  }
  assert.equal(runtimes[0].version.precision, "patch");
});
