const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parseRuntimeConfig } = require("../../out/configuration/parseRuntimeConfig.js");
const { findRuntimeFlags } = require("../../out/configuration/runtime-config/runtimeFlags.js");
const { parseNodeImage } = require("../../out/configuration/docker/nodeImage.js");

/** Reduces declarations to `[location, values]`, with `null` values when unresolved. */
const read = (kind, text) =>
  parseRuntimeConfig(kind, text).declarations.map((item) => [
    item.location,
    item.unresolvedReason === undefined ? item.values : null,
  ]);

test("Docker image references", () => {
  const cases = {
    "node:20.11.1-alpine3.19": "20.11.1",
    "node:18": "18",
    node: "latest",
    "node:alpine": "latest",
    "node:bookworm-slim": "latest",
    "node:lts-slim": "lts/*",
    "node:hydrogen-alpine": "hydrogen",
    "docker.io/library/node:16": "16",
    "registry.local:5000/mirror/node:22": "22",
    "registry.local:5000/mirror/node": "latest",
    "cimg/node:18.17": "18.17",
    "node:20@sha256:abc": "20",
    "gcr.io/distroless/nodejs20-debian12": "20",
  };
  for (const [reference, version] of Object.entries(cases)) {
    assert.equal(parseNodeImage(reference)?.version, version, reference);
  }
  for (const reference of ["nginx:20", "my-node:18", "node-exporter:1", "node/tool:3"]) {
    assert.equal(parseNodeImage(reference), undefined, reference);
  }
  assert.match(parseNodeImage("node@sha256:abc").unresolvedReason, /digest/);
});

test("Dockerfile stages, arguments, continuations and comments", () => {
  const text = [
    "ARG VERSION=18",
    "# FROM node:8",
    "FROM node:${VERSION}-slim AS base",
    "FROM base AS build",
    "FROM \\",
    "  node:${OTHER:-20}",
    "FROM node:$MISSING",
    "FROM nginx:1.25",
  ].join("\n");
  const { declarations } = parseRuntimeConfig("dockerfile", text);
  assert.deepEqual(
    declarations.map((item) => [item.line, item.unresolvedReason === undefined ? item.values : null]),
    [
      [3, ["18"]],
      [5, ["20"]],
      [7, null],
    ],
  );
  assert.match(parseRuntimeConfig("dockerfile", "FROM $BASE").notes.join(), /line 1: the base image/);
});

test("Docker Compose uses inline defaults only", () => {
  const text = "services:\n  web:\n    image: node:${NODE:-16}\n  job:\n    image: node:${NODE}\n  db:\n    image: postgres:16\n";
  assert.deepEqual(read("docker-compose", text), [
    ["services.web.image", ["16"]],
    ["services.job.image", null],
  ]);
});

test("version files", () => {
  assert.deepEqual(read("nvmrc", "# comment\r\n\r\nlts/hydrogen # why\r\n"), [["content", ["lts/hydrogen"]]]);
  assert.match(parseRuntimeConfig("nvmrc", "\n").notes.join(), /empty/);
  assert.deepEqual(read("tool-versions", "python 3.12\nnodejs 20.1.0 18.0.0\n"), [["nodejs", ["20.1.0"]]]);
});

test("package.json declarations and hints", () => {
  const { declarations } = parseRuntimeConfig(
    "package-json",
    JSON.stringify({
      engines: { node: ">=18" },
      volta: { node: "20.1.0" },
      devEngines: { runtime: [{ name: "bun", version: "1" }, { name: "node", version: "22" }] },
      devDependencies: { "@types/node": "^20" },
    }),
  );
  assert.deepEqual(
    declarations.map((item) => [item.source, item.role, item.values[0]]),
    [
      ["engines", "declaration", ">=18"],
      ["volta", "declaration", "20.1.0"],
      ["dev-engines", "declaration", "22"],
      ["types-node", "hint", "^20"],
    ],
  );
});

test("GitHub Actions: matrix, env, nested matrix, containers and unknown expressions", () => {
  const text = `
env: { NODE: 18.10 }
jobs:
  matrix:
    strategy: { matrix: { node: [16, 18], cfg: [{ v: 20 }], include: [{ node: 22 }, { os: x }] } }
    container: node:\${{ matrix.node }}-alpine
    steps:
      - uses: actions/setup-node@v4
        with: { node-version: "\${{ matrix.node }}.x" }
      - uses: actions/setup-node@v4
        with: { node-version: "\${{ matrix.cfg.v }}" }
      - uses: actions/setup-node@v4
        with: { node-version: "\${{ env.NODE }}" }
      - uses: actions/setup-node@v4
        with: { node-version: "\${{ inputs.node }}" }
      - uses: actions/setup-node@v4
        with: { node-version-file: .nvmrc }
      - uses: actions/setup-python@v5
        with: { node-version: 3 }
  dynamic:
    strategy: { matrix: { node: "\${{ fromJSON(needs.x.outputs.y) }}" } }
    steps:
      - uses: actions/setup-node@v4
        with: { node-version: "\${{ matrix.node }}" }
`;
  assert.deepEqual(read("github-actions", text), [
    ["jobs.matrix.container", ["16", "18", "22"]],
    ["jobs.matrix.steps[0].with.node-version", ["16.x", "18.x", "22.x"]],
    ["jobs.matrix.steps[1].with.node-version", ["20"]],
    ["jobs.matrix.steps[2].with.node-version", ["18.10"]],
    ["jobs.matrix.steps[3].with.node-version", null],
    ["jobs.dynamic.steps[0].with.node-version", null],
  ]);
});

test("GitLab CI resolves variables from the job before the global scope", () => {
  const text =
    "variables: { V: '16' }\ndefault: { image: { name: 'node:$V' } }\ntest: { image: 'node:${V}', variables: { V: '18' } }\nlint: { image: 'node:$UNKNOWN' }\n";
  assert.deepEqual(read("gitlab-ci", text), [
    ["default.image", ["16"]],
    ["test.image", ["18"]],
    ["lint.image", null],
  ]);
});

test("Azure Pipelines resolves variables and matrix legs", () => {
  const text = `
variables: [{ name: fixed, value: 18.x }]
jobs:
  - strategy: { matrix: { a: { node: 16.x }, b: { node: 20.x } } }
    steps:
      - { task: NodeTool@0, inputs: { versionSpec: $(node) } }
      - { task: UseNode@1, inputs: { version: $(fixed) } }
      - { task: NodeTool@0, inputs: { versionSpec: $(elsewhere) } }
`;
  assert.deepEqual(read("azure-pipelines", text), [
    ["jobs[0].steps[0].inputs.versionSpec", ["16.x", "20.x"]],
    ["jobs[0].steps[1].inputs.version", ["18.x"]],
    ["jobs[0].steps[2].inputs.versionSpec", null],
  ]);
});

test("CircleCI, Bitbucket, Travis and deployment files", () => {
  assert.deepEqual(
    read("circleci", "jobs:\n  a:\n    docker:\n      - image: cimg/node:18.17\n      - image: cimg/node:<< parameters.v >>\n"),
    [
      ["jobs.a.docker[0].image", ["18.17"]],
      ["jobs.a.docker[1].image", null],
    ],
  );
  assert.deepEqual(read("bitbucket-pipelines", "image: node:20\n"), [["image", ["20"]]]);
  assert.deepEqual(read("travis", "node_js: [14, lts/*]\n"), [["node_js", ["14", "lts/*"]]]);
  assert.deepEqual(read("deployment", "Resources:\n  F:\n    Role: !GetAtt R.Arn\n    Runtime: nodejs18.x\n"), [
    ["Resources.F.Runtime", ["18"]],
  ]);
  assert.deepEqual(read("deployment", "provider: { runtime: python3.12 }\n"), []);
  assert.match(parseRuntimeConfig("jenkins", "node { }").notes.join(), /not analyzed/);
});

test("YAML errors do not quote file content", () => {
  assert.throws(
    () => parseRuntimeConfig("docker-compose", "a: 1\nb: [do-not-leak\n"),
    (error) => error.name === "ConfigParseError" && !error.message.includes("do-not-leak"),
  );
});

test("runtime flags keep names and drop values", () => {
  const cases = [
    ["node --require ./a.js --inspect=0.0.0.0:9229 app.js --app-flag", ["--require", "--inspect"]],
    ["cross-env NODE_OPTIONS='--max-old-space-size=8192 --no-warnings' jest --ci", ["--max-old-space-size", "--no-warnings"]],
    ["npm run x && node --no-deprecation y.js", ["--no-deprecation"]],
    ['["node","--trace-warnings","a.js"]', ["--trace-warnings"]],
    ["node -e 'run()' --not-a-node-flag", []],
    ["ts-node --files a.ts", []],
  ];
  for (const [command, expected] of cases) {
    assert.deepEqual(findRuntimeFlags(command), expected, command);
  }
});

test("commands of node itself are found after its options, and scripts are not commands", () => {
  const { findNodeCommands } = require("../../out/configuration/runtime-config/runtimeFlags.js");
  const cases = [
    ["node debug app.js", ["debug"]],
    ["node --inspect-port=9230 debug app.js", ["debug"]],
    ["node -r ./setup.js debug app.js", ["debug"]],
    ['["node","debug","app.js"]', ["debug"]],
    ["npm run build && node inspect app.js", ["inspect"]],
    ["node app.js debug", []],
    ["node ./debug", []],
    ["node -e 'debug()'", []],
    ["nodemon debug", []],
  ];
  for (const [command, expected] of cases) {
    assert.deepEqual(findNodeCommands(command), expected, command);
  }
});
