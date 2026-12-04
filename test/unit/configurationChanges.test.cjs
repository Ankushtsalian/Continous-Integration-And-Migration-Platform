// Configuration edits: each must change exactly one declared version, or be left to the developer.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createSession, temporaryWorkspace } = require("../helpers.cjs");

async function propose(context, files, target = "22.15.0") {
  const root = await temporaryWorkspace(context, { "package.json": "{}", ...files });
  const { session } = await createSession();
  await session.analyze(root);
  session.setSourceOverride("14.21.3");
  session.setTarget(target);
  return session;
}

/** Applies all proposals of one file and returns its text. */
async function result(context, file, text, target) {
  const session = await propose(context, { [file]: text }, target);
  const changes = session.state.configurationChanges.filter(({ change }) => change.file === file);
  return changes.length === 0 ? undefined : (await session.previewChanges(changes.map(({ change }) => change.id))).proposed;
}

test("each supported file kind gets its version replaced and nothing else", async (context) => {
  const cases = [
    [".nvmrc", "v14.21.3\r\n", "v22.15.0\r\n"],
    [".node-version", "14\n", "22\n"],
    [".tool-versions", "python 3.14.0\nnodejs 14.21.3 # 14.21.3 is old\n", "python 3.14.0\nnodejs 22.15.0 # 14.21.3 is old\n"],
    ["package.json", '{\n\t"version": "14.21.3",\n\t"engines": { "node": "14.x" },\n\t"volta": { "node": "14.21.3" }\n}', '{\n\t"version": "14.21.3",\n\t"engines": { "node": "22.x" },\n\t"volta": { "node": "22.15.0" }\n}'],
    ["package.json", '{ "engines": { "node": "^14.17.0" } }', '{ "engines": { "node": "^22.15.0" } }'],
    ["Dockerfile", "# node:14\nFROM node:14-alpine3.14 AS build\nRUN echo 14\nFROM node:14.21.3-slim\n", "# node:14\nFROM node:22-alpine3.14 AS build\nRUN echo 14\nFROM node:22.15.0-slim\n"],
    ["Dockerfile", "ARG NODE_VERSION=14\nFROM node:${NODE_VERSION} AS a\nFROM node:${NODE_VERSION}-slim\n", "ARG NODE_VERSION=22\nFROM node:${NODE_VERSION} AS a\nFROM node:${NODE_VERSION}-slim\n"],
    ["docker-compose.yml", "services:\n  web:\n    image: node:14 # runtime\n    ports: ['14:14']\n", "services:\n  web:\n    image: node:22 # runtime\n    ports: ['14:14']\n"],
    [".github/workflows/ci.yml", "jobs:\n  test:\n    timeout-minutes: 14\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 14\n", "jobs:\n  test:\n    timeout-minutes: 14\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n"],
    [".github/workflows/ci.yml", "env:\n  NODE: '14'\njobs:\n  test:\n    steps:\n      - uses: actions/setup-node@v4\n        with: { node-version: '${{ env.NODE }}' }\n", "env:\n  NODE: '22'\njobs:\n  test:\n    steps:\n      - uses: actions/setup-node@v4\n        with: { node-version: '${{ env.NODE }}' }\n"],
    [".gitlab-ci.yml", "image: node:14\n", "image: node:22\n"],
    ["serverless.yml", "provider:\n  runtime: nodejs14.x\n", "provider:\n  runtime: nodejs22.x\n"],
  ];
  for (const [file, before, after] of cases) {
    assert.equal(await result(context, file, before), after, file);
  }
});

test("declarations that need a decision are left to the developer", async (context) => {
  const manual = [
    ["package.json", '{ "engines": { "node": ">=14 <16" } }'],
    ["package.json", '{ "devDependencies": { "@types/node": "^14.18.0" } }'],
    [".nvmrc", "lts/fermium\n"],
    ["Dockerfile", "FROM node:14@sha256:0123456789abcdef\n"],
    ["Dockerfile", "ARG VERSION\nFROM node:$VERSION\n"],
    [".github/workflows/ci.yml", "jobs:\n  test:\n    strategy: { matrix: { node: [14, 16] } }\n    steps:\n      - uses: actions/setup-node@v4\n        with: { node-version: '${{ matrix.node }}' }\n"],
  ];
  for (const [file, text] of manual) {
    const session = await propose(context, { [file]: text });
    assert.deepEqual(session.state.configurationChanges, [], `${file}: ${text}`);
    const [stage] = session.state.planning.plans.direct.stages;
    assert.ok(stage.configurationChanges.some((change) => change.file === file && change.guidance), `${file} is still reported`);
  }
});

test("a version that YAML would read as another number is not written", async (context) => {
  const workflow = (version) => `jobs:\n  a:\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: ${version}\n`;
  const file = ".github/workflows/ci.yml";
  assert.equal(await result(context, file, workflow("14.17"), "22.10.0"), undefined);
  assert.equal(await result(context, file, workflow("14.17"), "22.11.0"), workflow("22.11"));
  assert.equal(await result(context, file, workflow('"14.17"'), "22.10.0"), workflow('"22.10"'));
  assert.equal(await result(context, ".tool-versions", "nodejs 14.17\n", "22.10.0"), "nodejs 22.10\n");
});

test("an exact version is written where only exact versions are allowed", async (context) => {
  const proposed = await result(context, "package.json", '{ "volta": { "node": "14.21.3" } }', "22");
  assert.match(proposed, /"node": "22\.\d+\.\d+"/);
});

test("risk depends on what a change reaches, and another target needs a new decision", async (context) => {
  const session = await propose(context, {
    ".nvmrc": "14.21.3",
    Dockerfile: "FROM node:14\n",
    "serverless.yml": "provider:\n  runtime: nodejs14.x\n",
  });
  const risks = () => session.state.configurationChanges.map(({ change }) => [change.file, change.risk]);
  assert.deepEqual(risks(), [[".nvmrc", "low"], ["Dockerfile", "medium"], ["serverless.yml", "high"]]);
  const ids = session.state.configurationChanges.map(({ change }) => change.id);
  assert.throws(() => session.decide(ids, "approved"), /own confirmation/);
  session.decide(ids, "approved", [ids[2]]);
  assert.ok(session.state.configurationChanges.every((item) => item.decision === "approved"));
  session.setTarget("24");
  assert.ok(session.state.configurationChanges.every((item) => item.decision === "pending"));
  session.setScope(["runtime"]);
  assert.deepEqual(session.state.configurationChanges, []);
});
