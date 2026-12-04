const assert = require("node:assert/strict");
const { test } = require("node:test");
const { detect, fixture, runtimes, temporaryWorkspace } = require("../helpers.cjs");

test("agreeing files give a high-confidence version", async () => {
  const result = await detect(fixture("consistent-node14"), runtimes("24.1.0"));
  assert.equal(result.status, "detected");
  assert.equal(result.version.text, "14.21.3");
  assert.equal(result.confidence, "high");
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(
    result.evidence.map((item) => [item.source, item.role, item.spec.text]),
    [
      ["ci", "declaration", "14"],
      ["nvmrc", "declaration", "14.21.3"],
      ["dockerfile", "declaration", "14"],
      ["engines", "declaration", ">=14.17 <15"],
      ["types-node", "hint", "^14.18.0"],
      ["local-runtime", "hint", "24.1.0"],
    ],
  );
});

test("contradictions are reported and no version is chosen", async () => {
  const result = await detect(fixture("conflicting-versions"));
  assert.equal(result.status, "conflict");
  assert.equal(result.version, undefined);
  assert.equal(result.confidence, "none");
  assert.deepEqual(
    result.conflicts.map((conflict) => conflict.message),
    [
      ".nvmrc:1 declares 14, but Dockerfile:1 declares 18.19.0.",
      ".nvmrc:1 declares 14, but package.json (engines.node) declares >=16.",
    ],
  );
  // All evidence survives, including the floating `node:lts` image.
  assert.equal(result.evidence.length, 4);
  assert.deepEqual(result.suggestions.map((version) => version.text), ["14", "18.19.0", "16.0.0"]);
});

test("ranges and matrices alone do not become a version", async () => {
  const result = await detect(fixture("range-only"));
  assert.equal(result.status, "range-only");
  assert.equal(result.version, undefined);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.suggestions.map((version) => version.text), ["18.0.0", "18.12.0"]);
});

test("another package in a monorepo does not create a conflict", async () => {
  const result = await detect(fixture("monorepo"));
  assert.equal(result.status, "detected");
  assert.equal(result.version.text, "20.11.1");
  assert.deepEqual(
    result.evidence.filter((item) => !item.inScope).map((item) => item.file),
    ["packages/legacy/Dockerfile", "packages/legacy/package.json"],
  );
});

test("exact versions that differ within one release line still conflict", async (context) => {
  const root = await temporaryWorkspace(context, { "package.json": "{}", ".nvmrc": "18.20.1", Dockerfile: "FROM node:18.19.0" });
  assert.equal((await detect(root)).status, "conflict");
});

test("a pin inside the CI matrix is not a conflict, and one outside it is", async (context) => {
  const travis = "node_js: [16, 18]\n";
  const inside = await temporaryWorkspace(context, { "package.json": "{}", ".nvmrc": "18", ".travis.yml": travis });
  assert.equal((await detect(inside)).version.text, "18");
  const outside = await temporaryWorkspace(context, { "package.json": "{}", ".nvmrc": "14", ".travis.yml": travis });
  assert.equal((await detect(outside)).status, "conflict");
});

test("codenames resolve to their release line; moving aliases do not", async (context) => {
  const codename = await temporaryWorkspace(context, { "package.json": "{}", ".nvmrc": "lts/Hydrogen" });
  assert.equal((await detect(codename)).version.text, "18");

  for (const alias of ["lts/*", "node", "latest", "lts/-1"]) {
    const floating = await temporaryWorkspace(context, { "package.json": "{}", ".nvmrc": alias });
    const result = await detect(floating);
    assert.equal(result.status, "undetermined", alias);
    assert.equal(result.evidence[0].spec.kind, "floating", alias);
  }
});

test("hints alone never decide the version", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": '{"devDependencies":{"@types/node":"^16.0.0"}}',
  });
  const result = await detect(root, runtimes("22.15.0"));
  assert.equal(result.status, "undetermined");
  assert.equal(result.version, undefined);
  assert.deepEqual(result.suggestions.map((version) => version.text), ["16", "22.15.0"]);
});

test("confidence reflects how strong the evidence is", async (context) => {
  const single = await temporaryWorkspace(context, { "package.json": "{}", ".nvmrc": "18" });
  assert.equal((await detect(single)).confidence, "medium");
  const ciOnly = await temporaryWorkspace(context, { "package.json": "{}", ".travis.yml": "node_js: 18\n" });
  assert.equal((await detect(ciOnly)).confidence, "low");
  const withUnknown = await temporaryWorkspace(context, {
    "package.json": '{"engines":{"node":"18"}}',
    ".nvmrc": "18",
    Dockerfile: "FROM node:$V",
  });
  assert.equal((await detect(withUnknown)).confidence, "medium");
});

test("an unreadable configuration file is a warning, not a failure or a leak", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": "{}",
    ".nvmrc": "20",
    "docker-compose.yml": "services: [do-not-leak\n",
  });
  const result = await detect(root);
  assert.equal(result.version.text, "20");
  assert.match(result.warnings.join(), /docker-compose\.yml was not used as version evidence: invalid YAML/);
  assert.doesNotMatch(JSON.stringify(result), /do-not-leak/);
});
