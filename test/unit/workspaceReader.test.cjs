const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { WorkspaceReader } = require("../../out/core/workspace/WorkspaceReader.js");
const { isSecretPath } = require("../../out/core/workspace/secretFiles.js");
const { temporaryWorkspace } = require("../helpers.cjs");

test("refuses paths outside the workspace", async (context) => {
  const root = await temporaryWorkspace(context, { "ws/a.txt": "a", "outside.txt": "x", "ws-sibling/b.txt": "b" });
  const reader = await WorkspaceReader.open(path.join(root, "ws"));
  assert.equal(await reader.readText("a.txt"), "a");
  for (const target of ["../outside.txt", "../ws-sibling/b.txt", path.join(root, "outside.txt")]) {
    await assert.rejects(reader.readText(target), { code: "outside-workspace" });
  }
});

test("refuses files reached through a linked folder", async (context) => {
  const root = await temporaryWorkspace(context, { "ws/a.txt": "a", "outside/data.txt": "x" });
  await fs.symlink(path.join(root, "outside"), path.join(root, "ws", "link"), "junction");
  const reader = await WorkspaceReader.open(path.join(root, "ws"));
  await assert.rejects(reader.readText("link/data.txt"), { code: "outside-workspace" });
});

test("refuses secret folders reached through a link with a harmless name", async (context) => {
  const root = await temporaryWorkspace(context, { ".ssh/config": "x" });
  await fs.symlink(path.join(root, ".ssh"), path.join(root, "docs"), "junction");
  const reader = await WorkspaceReader.open(root);
  await assert.rejects(reader.readText("docs/config"), { code: "secret-file" });
});

test("refuses secret files, oversized files and folders", async (context) => {
  const root = await temporaryWorkspace(context, { ".env": "T=1", "big.txt": "x".repeat(50), "dir/a.txt": "" });
  const reader = await WorkspaceReader.open(root);
  await assert.rejects(reader.readText(".env"), { code: "secret-file" });
  await assert.rejects(reader.readText("dir/../.env"), { code: "secret-file" });
  await assert.rejects(reader.readText("big.txt", 10), { code: "too-large" });
  await assert.rejects(reader.readText("dir"), { code: "not-a-regular-file" });
  await assert.rejects(reader.readText("missing.txt"), { code: "unreadable" });
});

test("decodes UTF-8 with a byte order mark and UTF-16 from Windows PowerShell", async (context) => {
  const root = await temporaryWorkspace(context, {
    "utf8.txt": "﻿18",
    "utf16.txt": Buffer.from("﻿20\r\n", "utf16le"),
  });
  const reader = await WorkspaceReader.open(root);
  assert.equal(await reader.readText("utf8.txt"), "18");
  assert.equal(await reader.readText("utf16.txt"), "20\r\n");
});

test("rejects roots that are relative, missing or not folders", async (context) => {
  const root = await temporaryWorkspace(context, { "file.txt": "" });
  for (const target of ["relative", path.join(root, "missing"), path.join(root, "file.txt")]) {
    await assert.rejects(WorkspaceReader.open(target), { code: "invalid-root" });
  }
});

test("secret patterns cover credentials but not ordinary source or Docker files", () => {
  for (const file of [".env", ".env.local", "prod.env", ".npmrc", "a/.ssh/config", ".docker/config.json", "id_rsa", "x.pem", "client_secret.json", "Credentials.json", "src/secrets.ts", "config/credentials.js", "db-secret.mjs", "secrets/key.js"]) {
    assert.equal(isSecretPath(file), true, file);
  }
  for (const file of ["environment.ts", ".docker/Dockerfile", "src/secretsManager.ts", "src/credentialStore.js", "keyboard.js", ".nvmrc", "package.json"]) {
    assert.equal(isSecretPath(file), false, file);
  }
});
