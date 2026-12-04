// Runs test/vscode/smoke.cjs in the VS Code that is already installed. Nothing is
// downloaded. Set CIMP_VSCODE_PATH to the VS Code executable if it is not found.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const executable = findVscode();
if (!executable) {
  console.error("VS Code was not found. Set CIMP_VSCODE_PATH to its executable.");
  process.exit(1);
}

// A separate profile keeps the developer's own VS Code window and settings untouched.
const profile = mkdtempSync(path.join(os.tmpdir(), "cimp-vscode-"));
// The test changes files, so it works on a copy.
const workspace = path.join(profile, "project");
cpSync(path.join(root, "test", "fixtures", "consistent-node14"), workspace, { recursive: true });
const env = { ...process.env };
for (const name of Object.keys(env)) {
  // Set when this script is started from a VS Code terminal; they change how it launches.
  if (name === "ELECTRON_RUN_AS_NODE" || name.startsWith("VSCODE_")) {
    delete env[name];
  }
}

let output = "";
const child = spawn(
  executable,
  [
    workspace,
    `--extensionDevelopmentPath=${root}`,
    `--extensionTestsPath=${path.join(root, "test", "vscode", "smoke.cjs")}`,
    `--user-data-dir=${path.join(profile, "user")}`,
    `--extensions-dir=${path.join(profile, "extensions")}`,
    "--disable-workspace-trust",
    "--disable-updates",
    "--skip-welcome",
    "--skip-release-notes",
  ],
  { env, stdio: ["ignore", "pipe", "pipe"] },
);
for (const stream of [child.stdout, child.stderr]) {
  stream.on("data", (chunk) => {
    output += chunk;
  });
}
const timer = setTimeout(() => child.kill(), 120_000);
child.on("error", (error) => {
  console.error(`VS Code could not be started: ${error.message}`);
  process.exitCode = 1;
});
child.on("close", (code) => {
  clearTimeout(timer);
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    console.warn(`The temporary profile ${profile} could not be removed (${error.code}).`);
  }
  // The marker matters: an exit code of 0 alone does not prove that the test ran.
  const passed = code === 0 && output.includes("CIMP_SMOKE_PASSED");
  console.log(passed ? "VS Code smoke test passed." : `${output}\nVS Code smoke test failed (exit code ${code}).`);
  process.exitCode = passed ? 0 : 1;
});

function findVscode() {
  const { env: variables, platform } = process;
  const fromPath = (variables.PATH ?? "")
    .split(path.delimiter)
    // On Windows, `code` lives in <install>/bin, next to Code.exe's folder.
    .map((directory) => (platform === "win32" ? path.join(directory, "..", "Code.exe") : path.join(directory, "code")));
  return [
    variables.CIMP_VSCODE_PATH,
    platform === "darwin" ? "/Applications/Visual Studio Code.app/Contents/MacOS/Electron" : undefined,
    ...fromPath,
  ].find((candidate) => candidate && existsSync(candidate));
}
