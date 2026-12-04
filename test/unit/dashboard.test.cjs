const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { releaseImpact, uniqueFindings } = require("../../out/core/reporting/releaseImpact.js");
const { renderDashboard } = require("../../out/providers/dashboard/dashboardView.js");
const { html } = require("../../out/providers/dashboard/html.js");
const { createPack, createPlanner, createSession, fixture, repositoryRoot, runtimes, temporaryWorkspace } = require("../helpers.cjs");
const { parseRulePack } = require("../../out/rules/loader/rulePackParser.js");

const ALL = { severity: "all", openOnly: false };
const render = (session, filter = ALL, importedPacks = []) =>
  renderDashboard({ state: session.state, targets: [{ version: "24", description: "LTS" }], importedPacks, filter });
const decode = (text) =>
  text.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
/** Every button of the page, with the argument that a click sends. */
const buttons = (sections) =>
  [...Object.values(sections).join("").matchAll(/<button type="button"[^>]*? data-action="(\w+)" data-argument="([^"]*)"/g)].map(
    ([, action, argument]) => ({ action, argument: JSON.parse(decode(argument)) }),
  );

test("inserted values are always escaped, and markup is not escaped twice", () => {
  const hostile = `<img src=x onerror="alert('1')">&`;
  assert.equal(String(html`<p title="${hostile}">${[hostile]}</p>`).match(/[<>]/g).length, 4);
  assert.equal(String(html`${html`<b>${"a&b"}</b>`}${false}${undefined}${0}`), "<b>a&amp;b</b>0");
});

test("text from a project or a rule pack cannot become markup or a script link", async (context) => {
  const hostile = '<script>alert(1)</script>"\'';
  const pack = parseRulePack(createPack("acme", [{
    id: "r1", title: hostile, description: hostile, severity: "breaking", effectiveIn: ["18.0.0"],
    transformation: { kind: "manual", guidance: hostile }, validation: [hostile], rollback: hostile, references: ["javascript:alert(1)", 'https://a.example/"onclick="x'],
  }]));
  const { planner } = await createPlanner([pack], []);
  const root = await temporaryWorkspace(context, { "package.json": JSON.stringify({ name: hostile, engines: { node: "<b>" } }), ".nvmrc": "14.21.3" });
  const { session } = await createSession({ planner });
  await session.analyze(root);
  session.setTarget("24");
  const page = Object.values(render(session, ALL, [{ id: hostile, title: hostile, rules: 1 }])).join("");
  assert.match(page, /&lt;script&gt;/);
  assert.doesNotMatch(page, /<script|<b>|href="(?!https:\/\/)|"onclick/);
});

test("without an analysis the page offers one, and other sections are empty", () => {
  const sections = renderDashboard({ state: undefined, targets: [], importedPacks: [], filter: ALL });
  assert.deepEqual(buttons(sections).map((item) => item.action), ["analyze", "importRules", "teamFolder"]);
  assert.equal(sections.findings, "");
});

test("the page shows evidence, plan, changes, validation and history of a migration", async (context) => {
  const root = await temporaryWorkspace(context, {});
  fs.cpSync(fixture("consistent-node14"), path.join(root, "project"), { recursive: true });
  const { session } = await createSession({ storage: path.join(root, "storage"), runtimeProbe: { probe: async () => runtimes("22.15.0") } });
  await session.analyze(path.join(root, "project"));
  assert.match(render(session).header, /Select a target version/);
  session.setTarget("24");

  let sections = render(session);
  assert.match(sections.header, /orders-service[\s\S]*Node\.js 14\.21\.3[\s\S]*high confidence/);
  assert.match(sections.evidence, /\.nvmrc/);
  assert.match(sections.progress, /of \d+ decided/);
  assert.match(sections.plan, /14\.21\.3 → 16 → 18 → 20 → 22 → 24/);
  assert.match(sections.validation, /has not been validated/);
  const { change } = session.state.codeChanges[0];
  assert.ok(buttons(sections).some(({ action, argument }) => action === "approve" && argument.changeIds[0] === change.id));
  assert.ok(buttons(sections).some(({ action, argument }) => action === "openFile" && argument.path === "src/legacy.js" && argument.line > 0));
  assert.ok(!buttons(sections).some(({ action }) => action === "apply"), "nothing is approved");

  session.decide([change.id], "approved");
  assert.ok(buttons(render(session)).some(({ action }) => action === "apply"));
  const run = await session.applyApproved([change.id]);
  await session.validate([]);
  sections = render(session);
  assert.match(sections.validation, /Not available/);
  assert.match(sections.history, /Validated for Node\.js 24 without that runtime/);
  assert.deepEqual(
    buttons(sections).filter(({ action }) => action === "rollback").map((item) => item.argument),
    [{ runId: run.id }, { runId: run.id, runFile: "src/legacy.js" }],
  );
});

test("the filter changes the list and the chart together", async () => {
  const { session } = await createSession();
  await session.analyze(fixture("consistent-node14"));
  session.setTarget("24");
  const plan = session.state.planning.plans.direct;
  const listed = (filter) => Number(/\((\d+)\)/.exec(render(session, filter).findings)[1]);
  const charted = (filter) =>
    [...render(session, filter).impact.matchAll(/<span class="count">(\d+)</g)].reduce((sum, [, count]) => sum + Number(count), 0);
  for (const filter of [ALL, { severity: "breaking", openOnly: false }, { severity: "breaking", openOnly: true }, { severity: "warning", openOnly: true }]) {
    assert.equal(listed(filter), charted(filter), JSON.stringify(filter));
    assert.ok(listed(filter) > 0);
  }
  assert.equal(listed({ severity: "breaking", openOnly: true }), plan.summary.openBreaking);
  assert.doesNotMatch(render(session, { severity: "all", openOnly: true }).findings, /No use found/);
});

test("each change counts once, at the first release line on the path that has it", async () => {
  const { planner } = await createPlanner([
    parseRulePack(createPack("p", [
      { id: "a", effectiveIn: ["17.0.0"], severity: "breaking" },
      { id: "backported", effectiveIn: ["22.12.0", "20.19.0", "23.0.0"], severity: "breaking" },
      { id: "info", effectiveIn: ["18.0.0"], severity: "info" },
    ])),
  ], []);
  const { session } = await createSession({ planner });
  await session.analyze(fixture("consistent-node14"));
  session.setTarget("24");
  const { direct, sequential } = session.state.planning.plans;
  const lines = (plan, severities) => releaseImpact(plan, severities).filter((row) => row.total > 0).map((row) => row.line);
  assert.deepEqual(lines(direct, ["breaking"]), ["17", "20"]);
  assert.deepEqual(lines(sequential, ["breaking"]), ["17", "20"]);
  assert.deepEqual(lines(direct, ["breaking", "info"]), ["17", "18", "20"]);
  assert.equal(uniqueFindings(sequential).length, 3);
});

test("every button has a command, and the page loads only its two files", async () => {
  const panel = fs.readFileSync(path.join(repositoryRoot, "src/providers/dashboard/DashboardPanel.ts"), "utf8");
  const view = fs.readFileSync(path.join(repositoryRoot, "src/providers/dashboard/dashboardView.ts"), "utf8");
  const known = new Set([...panel.matchAll(/^ {2}(\w+): "cimp\./gm)].map((match) => match[1]));
  const used = [...view.matchAll(/data-action="(\w+)"|button\(\s*(?:"[^"]*"|`(?:[^`$]|\$\{[^}]*\})*`|[^,"]+),\s*"(\w+)"/g)].map((match) => match[1] ?? match[2]);
  assert.ok(used.length > 25);
  assert.deepEqual([...new Set(used)].filter((action) => !known.has(action) && !["setFilter", "openFile", "clearScan"].includes(action)), []);
  assert.match(panel, /default-src 'none'; base-uri 'none'; form-action 'none'; style-src \$\{source\}; script-src \$\{source\}"/);
  const client = ["dashboard.js", "dashboard.css"].map((name) => fs.readFileSync(path.join(repositoryRoot, "resources/dashboard", name), "utf8")).join("");
  assert.doesNotMatch(client, /https?:|\bfetch\b|XMLHttpRequest|WebSocket|sendBeacon|@import|url\(|\beval\b|\bimport\s*\(/);
  const { version } = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8"));
  assert.match(version, /^\d+\.\d+\.\d+$/);
});

test("changes are fixed where they are described, and the rest is marked as work by hand", async (context) => {
  const root = await temporaryWorkspace(context, {
    "package.json": '{"name":"x"}',
    ".nvmrc": "14.21.3",
    "a.js": "const util = require('util');\nutil.isString(a);\nutil.isString(b);\n",
  });
  const { session } = await createSession();
  await session.analyze(root);
  session.setTarget("24");
  const entry = () => render(session).findings.split('<li><details data-key="finding-').find((text) => text.startsWith("DEP0056-removed"));
  const action = (name) => buttons({ entry: entry().slice(entry().indexOf('class="actions"')) }).find((item) => item.action === name);
  const ids = session.state.codeChanges.map(({ change }) => change.id);
  assert.equal(ids.length, 2);
  assert.match(entry(), /low risk/);
  assert.deepEqual(action("autoFix").argument.changeIds, ids);
  assert.ok(buttons({ list: render(session).findings }).some((item) => item.action === "autoFix" && item.argument === null), "one button for all");
  assert.ok(!buttons({ list: render(session).findings }).some((item) => item.action === "apply"));

  session.decide([ids[0]], "rejected");
  assert.deepEqual(action("autoFix").argument.changeIds, [ids[1]], "a rejected change is not fixed with the rest");
  session.decide([ids[1]], "approved");
  assert.ok(buttons({ list: render(session).findings }).some((item) => item.action === "apply"));
  session.decide(ids, "rejected");
  assert.equal(action("autoFix"), undefined);
  assert.deepEqual(action("reset").argument.changeIds, ids);
  assert.match(render(session).findings, /By hand/);
});

test("fixes from Claude that are not saved have a button", async (context) => {
  const { session } = await createSession();
  await session.analyze(await temporaryWorkspace(context, { "package.json": "{}", ".nvmrc": "14.21.3" }));
  session.setTarget("24");
  const page = (waitingFixes) => renderDashboard({ state: session.state, targets: [], importedPacks: [], filter: ALL, waitingFixes });
  assert.ok(buttons(page(10)).some(({ action }) => action === "saveFixes"));
  assert.match(page(10).findings, /Save 10 fixes from Claude/);
  assert.ok(!buttons(page(0)).some(({ action }) => action === "saveFixes"));
});

test("npm work has a button, and entries without a check are kept apart", async (context) => {
  const root = await temporaryWorkspace(context, {
    ".nvmrc": "14.21.3",
    "backend/package.json": '{"dependencies":{"addon":"1"}}',
    "backend/package-lock.json": '{"lockfileVersion":1,"dependencies":{"addon":{"version":"1.0.0"}}}',
    "backend/node_modules/addon/package.json": '{"version":"1.0.0","dependencies":{"node-addon-api":"1"}}',
    "frontend/package.json": "{}",
  });
  const { session } = await createSession();
  await session.analyze(root);
  session.setTarget("24");
  const { findings } = render(session);
  const tasks = buttons({ findings }).filter(({ action }) => action === "packageTask").map(({ argument }) => argument);
  assert.deepEqual([...new Set(tasks)].sort(), ["install", "rebuild"]);
  const [checked, unchecked] = findings.split('data-key="not-checked"');
  assert.doesNotMatch(checked, /badge not-checked/);
  assert.match(unchecked, /Not checked by CIMP \(\d+\)/);
  assert.equal(buttons({ unchecked }).filter(({ action }) => action === "packageTask").length, 0);
});
