import { answerFor, createTaskList, failedTestFiles, isOutdated } from "../../core/handoff/claudeTasks";
import { scanPath, type PathScan } from "../../core/path-scan/pathScan";
import { describeEvidenceUse } from "../../core/reporting/discoveryReport";
import { isWebLink } from "../../core/reporting/markdown";
import { PACKAGE_TASK_COMMANDS, taskFor, type PackageTask } from "../../core/reporting/packageTasks";
import { releaseImpact, uniqueFindings } from "../../core/reporting/releaseImpact";
import { COMPARISON_TEXT, STATUS_TEXT } from "../../core/reporting/validationReport";
import { evidenceLabel } from "../../core/version-management/SourceVersionDetection";
import type { MigrationRun, ValidationResult, ValidationStatus } from "../../models/execution";
import { applicableChanges, canCheckBefore, changedSourceFiles, fixableChanges, openHandover, reviewedChanges, type MigrationSessionState } from "../../models/migration";
import { PLAN_AREAS, type Finding, type FindingStatus, type MigrationPlan } from "../../models/migrationPlan";
import type { RuleSeverity } from "../../models/migrationRule";
import type { ReviewedChange } from "../../models/sourceAnalysis";
import type { TaskAnswer } from "../../models/taskAnswer";
import { unique } from "../../utils/guards";
import { relatedTests } from "../../validation/relatedTests";
import type { VersionChoice } from "../versionChoices";
import { html, type Markup } from "./html";

/** Long lists would make the page slow. The sidebar and the reports have everything. */
const MAX_FINDINGS = 150;
const MAX_FILES = 100;
const MAX_EVIDENCE = 20;

export const SEVERITY_FILTERS = {
  breaking: { label: "Breaking", severities: ["breaking"] },
  warning: { label: "Breaking and warnings", severities: ["breaking", "warning"] },
  all: { label: "All", severities: ["breaking", "warning", "info"] },
} as const satisfies Record<string, { label: string; severities: readonly RuleSeverity[] }>;

export interface DashboardFilter {
  readonly severity: keyof typeof SEVERITY_FILTERS;
  /** Leaves out changes for which no use was found. */
  readonly openOnly: boolean;
}

export interface DashboardInput {
  readonly state: MigrationSessionState | undefined;
  readonly targets: readonly VersionChoice[];
  readonly importedPacks: readonly { readonly id: string; readonly title: string; readonly rules: number; readonly learned?: boolean }[];
  readonly filter: DashboardFilter;
  /** Fixes from Claude that were not saved yet. */
  readonly waitingFixes?: number;
  /** A file or folder of the project, to which the lists of changes are limited. */
  readonly scannedPath?: string;
  /** Through which the rules of a team are shared. */
  readonly teamFolder?: string;
}

const STATUSES: readonly { status: FindingStatus; label: string; icon: string }[] = [
  { status: "affected", label: "Found in this project", icon: "✕" },
  { status: "review", label: "Needs your review", icon: "!" },
  { status: "not-checked", label: "Not checked", icon: "?" },
  { status: "not-found", label: "No use found", icon: "✓" },
];
const VALIDATION_LOOK: Readonly<Record<ValidationStatus, { icon: string; tone: string }>> = {
  failed: { icon: "✕", tone: "affected" },
  warning: { icon: "!", tone: "review" },
  "not-available": { icon: "?", tone: "not-checked" },
  manual: { icon: "?", tone: "not-checked" },
  passed: { icon: "✓", tone: "not-found" },
};

/** The sections of the page, by the id of the element they fill. */
export type DashboardSections = Readonly<Record<string, string>>;

export function renderDashboard(input: DashboardInput): DashboardSections {
  const { state, filter, importedPacks } = input;
  const empty = html``;
  const plan = state?.planning.status === "ready" ? state.planning.plans[state.planning.selected] : undefined;
  const scan = state && input.scannedPath !== undefined ? scanPath(state, input.scannedPath) : undefined;
  const shown = scan?.state ?? state;
  const shownPlan = shown?.planning.status === "ready" ? shown.planning.plans[shown.planning.selected] : undefined;
  const sections: Record<string, Markup> = {
    header: renderHeader(input),
    progress: state ? renderProgress(state) : empty,
    overview: state ? renderOverview(state, plan) : empty,
    scan: renderScan(state, scan),
    impact: shownPlan ? renderImpact(shownPlan, filter) : empty,
    findings: shown && shownPlan ? renderFindings(shown, shownPlan, filter, input.waitingFixes ?? 0, scan?.path) : empty,
    changes: shown ? renderChanges(shown, scan !== undefined) : empty,
    plan: state ? renderPlan(state, plan) : empty,
    evidence: state ? renderEvidence(state) : empty,
    tests: state?.target ? renderChangedTests(state) : empty,
    validation: state?.target ? renderValidation(state) : empty,
    history: state ? renderHistory(state.runs) : empty,
    rules: renderRules(importedPacks, input.teamFolder),
  };
  return Object.fromEntries(Object.entries(sections).map(([id, markup]) => [id, markup.toString()]));
}

/** `argument` reaches the extension as JSON, which checks it before it does anything. */
function button(
  label: string,
  action: string,
  argument?: unknown,
  options: { primary?: boolean; pressed?: boolean; title?: string } = {},
): Markup {
  return html`<button type="button" data-action="${action}" data-argument="${JSON.stringify(argument ?? null)}"${
    options.primary === true && html` class="primary"`
  }${options.pressed !== undefined && html` aria-pressed="${String(options.pressed)}"`}${
    options.title !== undefined && html` title="${options.title}" aria-label="${options.title}"`
  }>${label}</button>`;
}

function fileLink(path: string, line?: number): Markup {
  const label = line === undefined ? path : `${path}:${line}`;
  return html`<button type="button" class="link" data-action="openFile" data-argument="${JSON.stringify({ path, line })}">${label}</button>`;
}

function badge(tone: string, icon: string, label: string): Markup {
  return html`<span class="badge"><span class="mark ${tone}" aria-hidden="true">${icon}</span>${label}</span>`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Rule titles mark code with backticks. */
function plain(title: string): string {
  return title.replaceAll("`", "");
}

function renderHeader({ state, targets }: DashboardInput): Markup {
  if (!state) {
    return html`<h1>CIMP: Node.js migration</h1>
      <p>Analyze the workspace to find out which Node.js version it uses. The analysis is local and reads files only.</p>
      <p>${button("Analyze workspace", "analyze", undefined, { primary: true })}</p>`;
  }
  const { source, target, planning, metadata } = state;
  const origin = {
    override: "set by you",
    migration: "before the applied changes",
    detected: `detected, ${state.detection.confidence} confidence`,
    none: state.detection.explanation,
  }[source.origin];
  const scope = planning.status === "ready" ? planning.plans[planning.selected].scope : undefined;
  return html`<h1>${metadata.projectName}</h1>
    <div class="versions">
      <div><span class="label">Source</span>
        <strong class="version">${source.version ? `Node.js ${source.version.text}` : "Not known"}</strong>
        <span class="muted">${origin}</span>
        <span class="buttons">${button("Change", "overrideSource", undefined, { title: "Change the source version" })}${
          (source.origin === "override" || source.origin === "migration") && button(source.origin === "migration" ? "Continue from the new version" : "Use detected", "clearSource")
        }</span></div>
      <form data-action="setTarget">
        <label class="label" for="target">Target</label>
        <input id="target" name="value" list="targets" autocomplete="off" spellcheck="false" placeholder="For example 24 or 22.15.0" value="${target?.version.text ?? ""}">
        <datalist id="targets">${targets.map(({ version, description }) => html`<option value="${version}">${description}</option>`)}</datalist>
        <button type="submit" class="primary">Set target</button>
        <span class="muted">${target ? target.lifecycleDetail : "Choose any version. You can change it at any time."}</span>
      </form>
    </div>
    ${
      planning.status === "ready" &&
      html`<div class="options">
        <div role="group" aria-label="Strategy"><span class="label">Strategy</span>${(["direct", "sequential"] as const).map((strategy) =>
          button(
            strategy === "direct" ? "Direct" : `Sequential (${plural(planning.comparison.sequentialStages, "stage")})`,
            "setStrategy",
            strategy,
            { pressed: planning.selected === strategy },
          ),
        )}</div>
        <div role="group" aria-label="Scope"><span class="label">Scope</span>${PLAN_AREAS.map((area) => {
          const selected = scope?.includes(area) === true;
          return button(
            area[0]?.toUpperCase() + area.slice(1),
            "setScope",
            PLAN_AREAS.filter((item) => (item === area ? !selected : scope?.includes(item))),
            { pressed: selected },
          );
        })}</div>
      </div>`
    }
    <p class="buttons">${button("Refresh analysis", "analyze")}${button("Discovery report", "showDiscovery")}</p>
    ${
      state.runs.some((run) => run.status === "applying") &&
      html`<p class="notice" role="alert">A migration was interrupted while files were changed. ${button("Recover", "recover", undefined, { primary: true })}</p>`
    }
    ${renderHandover(state)}
    ${
      metadata.analyzedPackages.length > 1 &&
      html`<p class="muted">${metadata.analyzedPackages.length} packages are analyzed together: ${metadata.analyzedPackages.map((directory) => directory || "workspace root").join(", ")}.</p>`
    }
    ${(target?.notices ?? []).map((notice) => html`<p class="notice">${notice}</p>`)}
    ${planning.status === "unavailable" && html`<p class="notice">${planning.reason}</p>`}`;
}

/** Limits the lists below to one file or folder. */
function renderScan(state: MigrationSessionState | undefined, scan: PathScan | undefined): Markup {
  const name = scan?.path === "" ? "." : scan?.path;
  return html`<h2>Scan a file or folder</h2>
    <form data-action="scan" class="buttons">
      <label class="hidden" for="scan-path">Path of the file or folder</label>
      <input id="scan-path" class="path" name="value" autocomplete="off" spellcheck="false" placeholder="For example src/auth.js or src" value="${name ?? ""}">
      <button type="submit" class="primary">${scan ? "Scan again" : "Scan"}</button>
      ${scan && button("Show the whole project", "clearScan")}
    </form>
    ${
      scan &&
      (scan.files.length === 0
        ? html`<p class="notice">CIMP analyzes no file in ${name}. Check the spelling. CIMP leaves out installed packages, build output, sample projects, and files that may contain secrets.</p>`
        : state?.planning.status === "ready" && html`<p>The changes below are only those in <strong>${name}</strong> (${plural(scan.files.length, "file")}).</p>`)
    }
    ${
      scan &&
      scan.skippedFiles.length > 0 &&
      html`<p class="notice">Not analyzed: ${scan.skippedFiles.slice(0, MAX_FILES).map(({ file, reason }) => html`<br>${fileLink(file)} ${reason}`)}</p>`
    }`;
}

/** Until the developer decides, everything that changes counts as the work of Claude. */
function renderHandover(state: MigrationSessionState): Markup | false {
  const run = openHandover(state);
  if (!run) {
    return false;
  }
  const created = run.created?.length ?? 0;
  return html`<p class="notice">Handed over to Claude on ${new Date(run.createdAt).toLocaleString()}. Changed since then: ${plural(run.files.length, "file")}${created > 0 && `, and ${created} new`}. ${
    run.files.length + created > 0
      ? button("Review Claude's changes", "reviewClaude", undefined, { primary: true })
      : "Refresh the analysis when Claude is done."
  }</p>`;
}

function renderProgress(state: MigrationSessionState): Markup {
  const changes = reviewedChanges(state);
  const decided = changes.filter((item) => item.decision !== "pending").length;
  const applied = state.runs.find((run) => run.status === "applied" && !run.author);
  const results = state.validation?.results;
  const failed = results?.filter((item) => item.status === "failed").length;
  const added = results?.filter((item) => item.comparison === "new-failure").length ?? 0;
  const steps: readonly { title: string; detail: string; done: boolean; failed?: boolean }[] = [
    { title: "Analyze", detail: `${plural(state.metadata.scannedFileCount, "file")} seen`, done: true },
    {
      title: "Plan",
      detail: state.planning.status === "ready" ? "ready" : "needs a source and a target",
      done: state.planning.status === "ready",
    },
    {
      title: "Review",
      detail: changes.length === 0 ? "nothing to review" : `${decided} of ${changes.length} decided`,
      done: state.planning.status === "ready" && decided === changes.length,
    },
    {
      title: "Apply",
      detail: applied ? `${plural(applied.files.length, "file")} changed` : "nothing applied",
      done: applied !== undefined,
    },
    {
      title: "Validate",
      detail: failed === undefined ? "not validated" : failed > 0 ? `${failed} failed${state.validation?.comparedWith === undefined ? "" : `, ${added} new`}` : "no check failed",
      done: failed === 0,
      failed: failed !== undefined && failed > 0,
    },
  ];
  // The first step that is not done is what to do next.
  const next = steps.findIndex((step) => !step.done);
  const stateOf = ({ done, failed: hasFailed }: (typeof steps)[number], index: number): { tone: string; mark: string; text: string } =>
    done
      ? { tone: "done", mark: "✓", text: "done" }
      : hasFailed
        ? { tone: "failed", mark: "✕", text: "failed" }
        : index === next
          ? { tone: "current", mark: String(index + 1), text: "next" }
          : { tone: "open", mark: String(index + 1), text: "to do" };
  return html`<h2 class="hidden">Progress</h2><ol class="steps">${steps.map((step, index) => {
    const { tone, mark, text } = stateOf(step, index);
    return html`<li class="${tone}"><span class="mark" aria-hidden="true">${mark}</span><span><strong>${step.title}</strong>${
      tone === "current" ? html` <span class="step-tag">next</span>` : html`<span class="hidden"> (${text})</span>`
    }<br><span class="muted">${step.detail}</span></span></li>`;
  })}</ol>`;
}

/** Colors that go with the overall risk. The pill always says it in words too. */
const RISK_LOOK = {
  high: { tone: "affected", icon: "✕", label: "High risk" },
  medium: { tone: "review", icon: "!", label: "Medium risk" },
  low: { tone: "not-found", icon: "✓", label: "Low risk" },
} as const;

function renderOverview(state: MigrationSessionState, plan: MigrationPlan | undefined): Markup {
  if (!plan) {
    return html``;
  }
  const { summary } = plan;
  const dependencies = plan.stages.at(-1)?.dependencies;
  const look = RISK_LOOK[plan.risk];
  // Each tile has a color of its own, so that it is found again at a glance. Only the risk tile shows a status.
  const tiles: readonly { label: string; value: string | number; detail: string; tone: string }[] = [
    { label: "Overall risk", value: plan.risk[0]?.toUpperCase() + plan.risk.slice(1), detail: "from open breaking changes and packages", tone: `tone-${look.tone}` },
    { label: "Open breaking changes", value: summary.openBreaking, detail: `${summary.affected} changes found in this project`, tone: "kind-breaking" },
    { label: "Affected files", value: plan.affectedFiles.length, detail: "code and configuration", tone: "kind-files" },
    {
      label: "Automatic changes",
      value: reviewedChanges(state).length,
      detail: `${summary.manualCodeTasks} more places to change by hand`,
      tone: "kind-automatic",
    },
    {
      label: "Packages that exclude the target",
      value: dependencies?.excluded.length ?? "–",
      detail: dependencies ? `${dependencies.counts.unknown} do not say` : "not in the scope",
      tone: "kind-packages",
    },
  ];
  return html`<div class="card tone-${look.tone}">
    <div class="card-head"><h2>Compatibility: Node.js ${plan.source.text} to ${plan.target.text}</h2>
      <span class="pill tone-${look.tone}"><span aria-hidden="true">${look.icon}</span> ${look.label}</span></div>
    <dl class="tiles">${tiles.map(
      ({ label, value, detail, tone }) =>
        html`<div class="${tone}"><dt>${label}</dt><dd class="value">${value}</dd><dd class="muted">${detail}</dd></div>`,
    )}</dl></div>`;
}

function renderImpact(plan: MigrationPlan, filter: DashboardFilter): Markup {
  const { severities } = SEVERITY_FILTERS[filter.severity];
  const statuses = STATUSES.filter(({ status }) => !(filter.openOnly && status === "not-found"));
  const rows = releaseImpact(plan, severities).map(({ line, counts }) => ({
    line,
    counts,
    total: statuses.reduce((sum, { status }) => sum + counts[status], 0),
  }));
  const largest = Math.max(1, ...rows.map((row) => row.total));
  const totals = (status: FindingStatus): number => rows.reduce((sum, row) => sum + row.counts[status], 0);
  return html`<h2>Changes by release</h2>
    <div class="options" role="group" aria-label="Filter changes"><span class="label">Show</span>${Object.entries(SEVERITY_FILTERS).map(
      ([severity, item]) => button(item.label, "setFilter", { ...filter, severity }, { pressed: filter.severity === severity }),
    )}${button("Hide changes with no use found", "setFilter", { ...filter, openOnly: !filter.openOnly }, { pressed: filter.openOnly })}</div>
    <figure>
      <figcaption>${{ breaking: "Breaking changes", warning: "Breaking changes and warnings", all: "All changes" }[filter.severity]} in each release line on the path</figcaption>
      <ul class="legend">${statuses.map(({ status, label: name, icon }) => html`<li>${badge(status, icon, `${name}: ${totals(status)}`)}</li>`)}</ul>
      <div class="chart">${rows.map((row) => {
        const summary = statuses.map(({ status, label: name }) => `${name}: ${row.counts[status]}`).join(", ");
        return html`<div class="row" tabindex="0" role="img" aria-label="Node.js ${row.line}. ${summary}" data-tip="${JSON.stringify([
          `Node.js ${row.line}`,
          ...statuses.map(({ status, label: name }) => `${row.counts[status]}  ${name}`),
        ])}"><span class="name">${row.line}</span><span class="track"><span class="bar" data-grow="${row.total}">${statuses.filter(
          ({ status }) => row.counts[status] > 0,
        ).map(({ status }) => html`<span class="segment ${status}" data-grow="${row.counts[status]}"></span>`)}</span><span class="count">${row.total}</span><span data-grow="${largest - row.total}"></span></span></div>`;
      })}</div>
      <details data-key="impact-table"><summary>Show as a table</summary>
        <table><thead><tr><th>Release line</th>${statuses.map((item) => html`<th class="number">${item.label}</th>`)}</tr></thead>
        <tbody>${rows.map((row) => html`<tr><td>${row.line}</td>${statuses.map(({ status }) => html`<td class="number">${row.counts[status]}</td>`)}</tr>`)}</tbody></table>
      </details>
    </figure>`;
}

function renderFindings(
  state: MigrationSessionState,
  plan: MigrationPlan,
  filter: DashboardFilter,
  waiting: number,
  /** Set if the state is limited to it. */
  path: string | undefined,
): Markup {
  const changes = reviewedChanges(state);
  const changesOf = ({ usages = [] }: Finding): readonly ReviewedChange[] => {
    const ids = new Set(usages.map((usage) => usage.changeId));
    return changes.filter(({ change }) => ids.has(change.id));
  };
  const severities: readonly RuleSeverity[] = SEVERITY_FILTERS[filter.severity].severities;
  const order = (status: FindingStatus): number => STATUSES.findIndex((item) => item.status === status);
  const findings = uniqueFindings(plan)
    .filter(({ rule, status }) => severities.includes(rule.severity) && !(filter.openOnly && status === "not-found"))
    .map((finding) => ({ finding, proposed: changesOf(finding) }))
    .sort(
      (left, right) =>
        order(left.finding.status) - order(right.finding.status) ||
        Number(right.proposed.length > 0) - Number(left.proposed.length > 0),
    );
  const checked = findings.filter(({ finding }) => finding.status !== "not-checked");
  const unchecked = findings.filter(({ finding }) => finding.status === "not-checked");
  const stageOf = ({ rule }: Finding): number =>
    plan.stages.findIndex((stage) => stage.findings.some((item) => item.rule.id === rule.id)) + 1;
  const answered = unchecked.filter(({ finding }) => {
    const answer = answerFor(state, finding);
    return answer && !isOutdated(finding, answer);
  }).length;
  const list = (items: typeof findings): Markup =>
    html`<ul class="findings">${items
      .slice(0, MAX_FINDINGS)
      .map(({ finding, proposed }) => renderFinding(finding, proposed, taskFor(finding, state.metadata), answerFor(state, finding), stageOf(finding), path))}</ul>
      ${items.length > MAX_FINDINGS && html`<p>${items.length - MAX_FINDINGS} more are in the migration plan.</p>`}`;
  return html`<h2>${filter.severity === "breaking" ? "Breaking changes" : "Changes"} (${findings.length})</h2>
    ${findings.length === 0 && html`<p>No change matches the filter.</p>`}
    ${
      changes.length > 0
        ? html`<p>${plural(changes.length, "automatic change")} ready: ${state.codeChanges.length} in code and ${state.configurationChanges.length} in version files.</p>`
        : html`<p>${
            state.runs.some((run) => run.status === "applied" && !run.author)
              ? "All automatic changes are applied."
              : "CIMP found no code or version file that it can change automatically."
          }</p>`
    }
    ${waiting > 0 && html`<p class="buttons">${button(`Save ${waiting === 1 ? "1 fix" : `${waiting} fixes`} from Claude`, "saveFixes", undefined, { primary: true })}<span class="muted">Not saved yet. Auto-fix can use them only after this</span></p>`}
    ${changes.length > 0 && renderReviewButtons(state, path !== undefined)}
    ${renderClaudeButton(state, path)}
    ${path === undefined && renderReviewAllButton(state, checked.filter(({ finding, proposed }) => stageOf(finding) === 1 && proposed.length === 0).map(({ finding }) => finding))}
    ${list(checked)}
    ${
      unchecked.length > 0 &&
      html`<details class="unchecked" data-key="not-checked"><summary><span class="title">Not checked by CIMP (${unchecked.length})</span>
        <span class="muted">CIMP has no check for these, so it cannot say whether they affect you${answered > 0 && `. Claude answered ${answered}`}</span></summary>${list(unchecked)}</details>`
    }`;
}

/** Claude Code gets only what CIMP cannot change itself. */
function renderClaudeButton(state: MigrationSessionState, path: string | undefined): Markup | false {
  const tasks = createTaskList(state, undefined, path);
  if (!tasks) {
    return renderLaterStages(state) || (path === undefined && state.answers.size > 0 && html`<p>Nothing is left for Claude. Its answers are kept until the code changes.</p>`);
  }
  return html`<p class="buttons">${button(`Fix ${plural(tasks.count, "open issue")} with Claude`, "claude", path === undefined ? undefined : { path }, { primary: true, title: "Prepare everything that needs attention for Claude Code" })}<span class="muted">Everything marked By hand${path !== undefined && " in the scanned path"}, and what needs your review. You start it in Claude Code</span></p>`;
}

/**
 * What needs a person stays open until the person says otherwise. One click closes all of it,
 * for example after reading Claude's answers.
 */
function renderReviewAllButton(state: MigrationSessionState, findings: readonly Finding[]): Markup | false {
  const open = findings.filter((finding) => finding.status === "review" && answerFor(state, finding)?.mark !== "reviewed");
  if (open.length === 0) {
    return false;
  }
  const answered = open.filter((finding) => answerFor(state, finding)).length;
  return html`<p class="buttons">${button(`Mark ${open.length} as reviewed`, "markReviewed", { ruleIds: open.map(({ rule }) => rule.id) }, { title: "Close every entry that needs your review" })}<span class="muted">${
    answered > 0 ? `Claude answered ${answered} of them. ` : ""
  }Read them first. You can open each one again</span></p>`;
}

/**
 * The work for Claude covers only the first stage, because a fix for a later one could break
 * the version the project moves to first. Without this, the open items of later stages look
 * as if Claude had been forgotten.
 */
function renderLaterStages({ planning, source }: MigrationSessionState): Markup | false {
  if (planning.status !== "ready") {
    return false;
  }
  const [first, ...later] = planning.plans[planning.selected].stages;
  const current = new Set(first?.findings.map(({ rule }) => rule.id));
  const waiting = new Set(
    later.flatMap(({ findings }) =>
      findings.filter(({ rule, status }) => (status === "affected" || status === "review") && !current.has(rule.id)).map(({ rule }) => rule.id),
    ),
  );
  if (!first || waiting.size === 0) {
    return false;
  }
  const isApplied = source.origin === "migration";
  return html`<p class="buttons"><span>Nothing is left for Claude in stage 1 (Node.js ${first.from.text} to ${first.to.text}). ${plural(waiting.size, "change")} of later stages ${waiting.size === 1 ? "waits" : "wait"} until the project works on Node.js ${first.to.text}. ${
    isApplied ? "Test it on that version, then continue from it." : "Apply the version change of stage 1 first, or upgrade in one step."
  }</span>${isApplied && button("Continue from the new version", "clearSource", undefined, { primary: true })}${button("Switch to the direct plan", "setStrategy", "direct")}</p>`;
}

/** For all changes, including those of version files, which belong to no entry of the list. */
function renderReviewButtons(state: MigrationSessionState, isLimited: boolean): Markup {
  const changes = reviewedChanges(state);
  if (isLimited) {
    // The other buttons always mean the whole project.
    return html`<p class="buttons">${renderFixButton("all changes in the scanned path", changes)}</p>${renderWaiting(state, changes)}`;
  }
  const fixable = fixableChanges(changes).length;
  const open = changes.filter(({ change, decision }) => decision === "pending" && change.risk !== "high").length;
  const applicable = applicableChanges(state).length;
  return html`<p class="buttons">${
    fixable > 0 && button(`Auto-fix all (${fixable})`, "autoFix", undefined, { primary: true, title: "Auto-fix all changes of every risk" })
  }${open > 0 && button(`Only approve low and medium risk (${open})`, "approveAll")}${
    changes.some((item) => item.decision === "approved") && button("Preview approved changes", "previewApproved")
  }${applicable > 0 && button(`Apply ${plural(applicable, "approved change")}`, "apply")}</p>${renderWaiting(state, changes)}`;
}

/** Without this, an approved change that has to wait looks as if nothing happened. */
function renderWaiting({ planning }: MigrationSessionState, changes: readonly ReviewedChange[]): Markup | false {
  const waiting = changes.filter(({ waitsForStage, decision }) => waitsForStage !== undefined && decision !== "rejected").length;
  if (waiting === 0 || planning.status !== "ready") {
    return false;
  }
  const stop = planning.plans[planning.selected].stages[0]?.to.text ?? "";
  return html`<p class="buttons"><span>${plural(waiting, "change")} cannot be applied yet, because the new code does not work on Node.js ${stop}, the next step of this plan. Finish that step first, or upgrade in one step.</span>${button(
    "Switch to the direct plan",
    "setStrategy",
    "direct",
  )}</p>`;
}

function renderFixButton(title: string, proposed: readonly ReviewedChange[]): Markup | false {
  const fixable = fixableChanges(proposed);
  return (
    fixable.length > 0 &&
    button(
      fixable.length > 1 ? `Auto-fix (${fixable.length})` : "Auto-fix",
      "autoFix",
      { changeIds: fixable.map(({ change }) => change.id) },
      { primary: true, title: `Auto-fix: ${title}` },
    )
  );
}

function renderDecisionButtons(item: ReviewedChange): Markup {
  const { change, decision } = item;
  const argument = { changeIds: [change.id] };
  const where = `${change.title}, ${change.file} line ${change.line}`;
  return html`${renderFixButton(where, [item])}${button("Preview", "preview", argument, { title: `Preview: ${where}` })}${
    decision !== "approved" && item.waitsForStage === undefined && button("Approve", "approve", argument, { title: `Approve: ${where}` })
  }${decision !== "rejected" && button("Reject", "reject", argument, { title: `Reject: ${where}` })}${
    decision !== "pending" && button("Reset", "reset", argument, { title: `Reset: ${where}` })
  }`;
}

/** What can be done about an entry of the list without opening it. */
function renderFindingActions(
  { rule, status, evidence }: Finding,
  proposed: readonly ReviewedChange[],
  task: PackageTask | undefined,
  firstStage: number,
): Markup {
  const title = plain(rule.title);
  if (task) {
    const command = PACKAGE_TASK_COMMANDS[task];
    return html`<span class="muted">npm</span>${button(`Run ${command}`, "packageTask", task, { primary: true, title: `Prepare ${command} in a terminal: ${title}` })}`;
  }
  if (proposed.length === 0) {
    const place = evidence.find((item) => item.file !== undefined);
    return html`${status !== "not-found" && html`<span class="muted">${rule.detection.kind === "manual" ? "Nothing to update in files" : "By hand"}${firstStage > 1 && `, at stage ${firstStage}`}</span>`}${
      place && button("Open file", "openFile", { path: place.file, line: place.line }, { title: `Open ${place.file}: ${title}` })
    }`;
  }
  const argument = { changeIds: proposed.map(({ change }) => change.id) };
  if (proposed.every((item) => item.decision === "rejected")) {
    return html`<span class="muted">Rejected</span>${button("Reset", "reset", argument, { title: `Reset: ${title}` })}`;
  }
  const risk = (["high", "medium", "low"] as const).find((level) => proposed.some(({ change }) => change.risk === level));
  const stage = Math.min(...proposed.map((item) => item.waitsForStage ?? 1));
  return html`<span class="muted">${risk} risk${stage > 1 && `, at stage ${stage}`}</span>${renderFixButton(title, proposed)}`;
}

/** Auto-fix changes every place, so there is nothing to hand over. */
function isAutomatic({ usages = [] }: Finding, proposed: readonly ReviewedChange[]): boolean {
  return (
    proposed.length > 0 &&
    proposed.every(({ decision }) => decision !== "rejected") &&
    usages.every(({ changeId }) => changeId !== undefined)
  );
}

function renderFinding(
  finding: Finding,
  proposed: readonly ReviewedChange[],
  task: PackageTask | undefined,
  answer: TaskAnswer | undefined,
  stage: number,
  path: string | undefined,
): Markup {
  const { rule, status, evidence, explanation, solutions = [] } = finding;
  const look = STATUSES.find((item) => item.status === status);
  const references = rule.references.map((reference) =>
    isWebLink(reference) ? html`<a href="${reference}">${reference}</a>` : html`${reference}`,
  );
  return html`<li><details data-key="finding-${rule.id}"><summary>${badge(status, look?.icon ?? "", look?.label ?? status)}
      <span class="title">${plain(rule.title)}</span><span class="muted">${rule.severity}, since ${rule.effectiveIn[0]}</span></summary>
    <div class="body">
      <p>${rule.description}</p>
      <p><strong>What to do:</strong> ${rule.transformation.guidance}</p>
      ${solutions.map((item) => html`<p><strong>Known solution:</strong> ${item}</p>`)}
      ${answer && answer.mark !== "reviewed" && html`<p><strong>Answer from Claude:</strong> ${answer.note ?? (answer.mark === "person" ? "A person has to decide." : "Done.")}${isOutdated(finding, answer) && ` ${plural(answer.changedFiles.length, "file")} changed since, so check again.`}</p>`}
      ${
        evidence.length > 0
          ? html`<p><strong>Evidence:</strong></p><ul>${evidence
              .slice(0, MAX_EVIDENCE)
              .map((item) => renderFindingEvidence(item))}</ul>
            ${evidence.length > MAX_EVIDENCE && html`<p>${evidence.length - MAX_EVIDENCE} more are in the migration plan.</p>`}`
          : html`<p>${explanation}.</p>`
      }
      ${
        proposed.length > 0 &&
        html`<p><strong>Automatic changes:</strong></p><ul>${proposed
          .slice(0, MAX_EVIDENCE)
          .map(
            (item) =>
              html`<li>${item.change.title}, ${item.change.file}:${item.change.line}, ${item.change.risk} risk, ${item.waitsForStage === undefined || item.decision === "rejected" ? item.decision : `can be applied at stage ${item.waitsForStage}`} <span class="inline">${renderDecisionButtons(item)}</span></li>`,
          )}</ul>
        ${proposed.length > MAX_EVIDENCE && html`<p>${proposed.length - MAX_EVIDENCE} more are under Proposed changes.</p>`}`
      }
      <p><strong>Check afterwards:</strong> ${rule.validation.join(" ")}</p>
      <p class="muted">Risk ${rule.risk}, confidence ${rule.confidence}, rule ${rule.id} (${rule.packId}). ${references.map(
        (reference, index) => html`${index > 0 && ", "}${reference}`,
      )}</p>
    </div></details><div class="actions">${
    answer?.mark === "reviewed" && proposed.length === 0
      ? html`<span class="muted">Reviewed by you</span>${button("Open again", "markReviewed", { ruleIds: [rule.id], reopen: true }, { title: `Open again: ${plain(rule.title)}` })}`
      : answer && !isOutdated(finding, answer) && proposed.length === 0
        ? html`<span class="muted">${answer.mark === "person" ? "For you to decide" : "Answered by Claude"}</span>`
        : renderFindingActions(finding, proposed, task, stage)
  }${
    answer?.mark !== "reviewed" &&
    status !== "not-found" &&
    !isAutomatic(finding, proposed) &&
    button("Claude", "claude", { ruleId: rule.id, ...(path === undefined ? {} : { path }) }, { title: `Fix with Claude: ${plain(rule.title)}` })
  }${
    // The same entries as "Mark … as reviewed": a review is kept for the versions of the first stage.
    status === "review" &&
    stage === 1 &&
    proposed.length === 0 &&
    answer?.mark !== "reviewed" &&
    button("Reviewed", "markReviewed", { ruleIds: [rule.id] }, { title: `Mark as reviewed: ${plain(rule.title)}` })
  }</div></li>`;
}

function renderFindingEvidence({ detail, file, line }: Finding["evidence"][number]): Markup {
  if (file === undefined) {
    return html`<li>${detail}</li>`;
  }
  // The link names the place already.
  const place = ` in ${line === undefined ? file : `${file}:${line}`}`;
  return html`<li>${detail.endsWith(place) ? detail.slice(0, -place.length) : detail === file ? "" : detail} ${fileLink(file, line)}</li>`;
}

function renderChanges(state: MigrationSessionState, isLimited: boolean): Markup {
  if (state.planning.status !== "ready") {
    return html``;
  }
  const changes = reviewedChanges(state);
  const files = unique(changes.map((item) => item.change.file));
  return html`<h2>Proposed changes (${changes.length})</h2>
    ${
      changes.length === 0
        ? html`<p>CIMP has no automatic change for this plan. The changes above say what to do by hand.</p>`
        : html`${renderReviewButtons(state, isLimited)}
          <p class="muted">Auto-fix approves and changes the files in one step, for every risk. It asks once and saves the original files first.</p>`
    }
    ${files.slice(0, MAX_FILES).map((file) => renderFile(file, changes.filter((item) => item.change.file === file)))}
    ${files.length > MAX_FILES && html`<p>${files.length - MAX_FILES} more files are in the CIMP sidebar.</p>`}`;
}

function renderFile(file: string, changes: readonly ReviewedChange[]): Markup {
  const count = (decision: ReviewedChange["decision"]): number => changes.filter((item) => item.decision === decision).length;
  return html`<details class="file" data-key="file-${file}"><summary><span class="title">${file}</span>
      <span class="muted">${plural(changes.length, "change")}: ${count("approved")} approved, ${count("rejected")} rejected, ${count("pending")} open</span></summary>
    <table><thead><tr><th>Line</th><th>Change</th><th>Risk</th><th>Decision</th><th></th></tr></thead><tbody>${changes.map(
      (item) => {
        const { change, decision, worksOnSource, waitsForStage, reasons } = item;
        return html`<tr><td class="number">${change.line}</td><td>${change.title}<br><span class="muted">${
          waitsForStage === undefined
            ? worksOnSource
              ? "Also works on the source version"
              : "Needs the new version"
            : `Can be applied at stage ${waitsForStage}`
        }${change.note !== undefined && `. ${plain(change.note)}`}</span>${
          reasons.length > 0 &&
          html`<details data-key="why-${change.id}"><summary>${change.confidence} confidence</summary><ul>${reasons.map((reason) => html`<li>${reason}</li>`)}</ul></details>`
        }</td><td>${change.risk}</td><td>${waitsForStage === undefined || decision === "rejected" ? decision : "waits"}</td>
        <td class="buttons">${renderDecisionButtons(item)}</td></tr>`;
      },
    )}</tbody></table></details>`;
}

function renderPlan(state: MigrationSessionState, plan: MigrationPlan | undefined): Markup {
  if (!plan || state.planning.status !== "ready") {
    return html``;
  }
  const { direct, sequential } = state.planning.plans;
  const row = (title: string, value: (item: MigrationPlan) => string | number): Markup =>
    html`<tr><th scope="row">${title}</th><td>${value(direct)}</td><td>${value(sequential)}</td></tr>`;
  const list = (title: string, items: readonly string[]): Markup | false =>
    items.length > 0 && html`<h3>${title}</h3><ul>${items.map((item) => html`<li>${item}</li>`)}</ul>`;
  return html`<h2>Migration plan</h2>
    <p class="buttons">${button("Open the full plan", "showPlan")}${button("Open the comparison", "showComparison")}</p>
    <ol class="stages">${plan.stages.map((stage) => {
      const open = stage.findings.filter((finding) => finding.status !== "not-found").length;
      return html`<li><strong>Node.js ${stage.from.text} to ${stage.to.text}</strong><br>
        ${plural(open, "open item")}, ${plural(stage.codeChanges.length, "automatic code change")}, ${plural(stage.configurationChanges.length, "configuration change")}<br>
        <span class="muted">${stage.lifecycle}. ${stage.localRuntimes.length > 0 ? "Installed on this machine." : "Not installed on this machine."}</span></li>`;
    })}</ol>
    <h3>Direct or sequential</h3>
    <table><thead><tr><td></td><th scope="col">Direct</th><th scope="col">Sequential</th></tr></thead><tbody>
      ${row("Path", (item) => [item.source.text, ...item.stages.map((stage) => stage.to.text)].join(" → "))}
      ${row("Rounds of testing", (item) => item.stages.length)}
      ${row("Open breaking changes", (item) => item.summary.openBreaking)}
      ${row("Overall risk", (item) => item.risk)}
    </tbody></table>
    ${list("Risks", plan.risks)}
    ${list("What CIMP does not know", plan.knowledgeGaps)}
    ${
      plan.affectedFiles.length > 0 &&
      html`<details data-key="affected-files"><summary>Affected files (${plan.affectedFiles.length})</summary><ul>${plan.affectedFiles
        .slice(0, MAX_FILES)
        .map((file) => html`<li>${fileLink(file)}</li>`)}</ul>${
        plan.affectedFiles.length > MAX_FILES && html`<p>${plan.affectedFiles.length - MAX_FILES} more are in the migration plan.</p>`
      }</details>`
    }`;
}

function renderEvidence({ detection, metadata, localRuntimes }: MigrationSessionState): Markup {
  const warnings = [...metadata.warnings, ...detection.warnings, ...localRuntimes.warnings];
  return html`<h2>Version evidence</h2>
    <p>${detection.explanation} Confidence: ${detection.confidence}.</p>
    ${detection.conflicts.map((conflict) => html`<p class="notice">${conflict.message}</p>`)}
    ${
      detection.evidence.length > 0 &&
      html`<table><thead><tr><th>Version</th><th>Source</th><th>Place</th><th>Use</th></tr></thead><tbody>${detection.evidence.map(
        (item) =>
          html`<tr><td>${item.spec.text || "(not set)"}</td><td>${evidenceLabel(item)}</td><td>${
            item.file === undefined ? item.location : fileLink(item.file, item.line)
          }</td><td>${describeEvidenceUse(item)}</td></tr>`,
      )}</tbody></table>`
    }
    ${warnings.length > 0 && html`<h3>Warnings from the analysis</h3><ul>${warnings.map((warning) => html`<li>${warning}</li>`)}</ul>`}`;
}

function renderValidation(state: MigrationSessionState): Markup {
  const { validation, target, baseline } = state;
  const run = button(validation ? "Validate again" : "Validate project", "validate", undefined, { primary: !validation });
  const before = baseline
    ? html`<p class="muted">Checked before the migration on ${new Date(baseline.finishedAt).toLocaleString()}${baseline.runtime !== undefined && `, with Node.js ${baseline.runtime}`}: ${baseline.results.length} checks ran, ${baseline.results.filter((item) => item.status === "failed").length} failed. A validation says which failures are new.
      ${canCheckBefore(state) && button("Check again", "checkBefore", undefined, { title: "Check the project again before the migration" })}</p>`
    : html``;
  if (!validation) {
    return html`<h2>Validation</h2>
      <p>The project has not been validated for Node.js ${target?.version.text} in its current state. You choose which checks run.</p>${before}
      <p class="buttons">${run}${!baseline && canCheckBefore(state) && html`${button("Check before migration", "checkBefore")}<span class="muted">Shows later what the migration broke, and what was broken already</span>`}</p>`;
  }
  const { results, runtime, finishedAt } = validation;
  return html`<h2>Validation: Node.js ${validation.target}</h2>
    <p>${runtime === undefined ? "This version is not installed, so nothing was verified on it." : `Node.js ${runtime} is installed on this machine.`}
      Finished ${new Date(finishedAt).toLocaleString()}.</p>
    ${before}
    <ul class="legend">${(Object.keys(VALIDATION_LOOK) as ValidationStatus[]).map((status) => {
      const { tone, icon } = VALIDATION_LOOK[status];
      return html`<li>${badge(tone, icon, `${STATUS_TEXT[status]}: ${results.filter((item) => item.status === status).length}`)}</li>`;
    })}</ul>
    <table><thead><tr><th>Check</th><th>Result</th><th>Detail</th><th class="number">Time</th></tr></thead><tbody>${results.map(renderResult)}</tbody></table>
    <p class="muted">Passed checks do not prove that the application works on the target version. Do the manual checks too.</p>
    <p class="buttons">${run}${button("Open the report", "showValidation")}${button("Tool output", "showToolOutput")}</p>`;
}

/**
 * The tests that load what Auto-fix or Claude changed. They run on their own, faster than a
 * whole validation, and what fails goes to Claude, whose check runs them again.
 */
function renderChangedTests(state: MigrationSessionState): Markup {
  const changed = changedSourceFiles(state);
  const heading = html`<h2>Tests of changed files</h2>`;
  if (changed.length === 0) {
    return html`${heading}<p>No source file was changed by Auto-fix or Claude yet. Afterwards, CIMP runs here only the tests that load the changed files.</p>`;
  }
  const tests = relatedTests(changed, state.sourceCode.links);
  const files = (list: readonly string[]): Markup =>
    html`${list.slice(0, MAX_FILES).map((file, index) => html`${index > 0 && ", "}${fileLink(file)}`)}${list.length > MAX_FILES && ` and ${list.length - MAX_FILES} more`}`;
  const last = state.changedTests;
  const failed = failedTestFiles(state);
  // Tests count only on the version that the project moves to first, as in validation.
  const stages = state.planning.status === "ready" ? state.planning.plans[state.planning.selected].stages : [];
  const stop = stages[0]?.to ?? state.target?.version;
  const canRun = (stages[0]?.localRuntimes ?? state.target?.localRuntimes ?? []).length > 0;
  const installed = state.localRuntimes.runtimes.map(({ version }) => version.text);
  const missing =
    tests.length > 0 &&
    !canRun &&
    html`<p class="notice">These tests run only on Node.js ${stop?.text ?? "of the target"}, ${
      stages.length > 1 ? "the first stop of the sequential plan" : "the target version"
    }, and it is not installed on this machine. ${
      installed.length > 0 ? `Installed: Node.js ${installed.join(", ")}. ` : ""
    }Install it, for example with <code>nvm install ${stop?.major ?? ""}</code>, then refresh the analysis.${
      stages.length > 1 && html` Or upgrade in one step, so that they run on the target. ${button("Switch to the direct plan", "setStrategy", "direct")}`
    }</p>`;
  return html`${heading}
    <p>${plural(changed.length, "file")} changed by Auto-fix or Claude. ${
      tests.length === 0
        ? "No test file loads them, directly or through other files. Test them by hand."
        : html`${plural(tests.length, "test file")} ${tests.length === 1 ? "loads" : "load"} them.`
    }</p>
    <details data-key="changed-files"><summary>Changed files</summary><p>${files(changed)}</p></details>
    ${tests.length > 0 && html`<details data-key="related-tests"><summary>Test files to run</summary><p>${files(tests)}</p></details>`}
    ${missing}
    ${
      last &&
      html`<p class="muted">Last run ${new Date(last.finishedAt).toLocaleString()}. Files changed since then are not covered by it.</p>
        <table><thead><tr><th>Check</th><th>Result</th><th>Detail</th><th class="number">Time</th></tr></thead><tbody>${last.results.map(renderResult)}</tbody></table>`
    }
    <p class="buttons">${
      tests.length > 0 &&
      canRun &&
      button(last ? "Run again" : "Run tests of changed files", "testChanged", undefined, { primary: !last || failed.length === 0, title: "Run only the tests that load the changed files, on the target version" })
    }${
      failed.length > 0 &&
      html`${button(`Fix ${plural(failed.length, "failing test file")} with Claude`, "claude", undefined, { primary: true })}<span class="muted">Claude's check runs them again until they pass</span>`
    }${last && button("Tool output", "showToolOutput")}</p>`;
}

function renderResult({ title, status, detail, command, durationMs, comparison, problems = [] }: ValidationResult): Markup {
  const { tone, icon } = VALIDATION_LOOK[status];
  return html`<tr><td>${title}${command !== undefined && html`<br><code>${command}</code>`}</td><td>${badge(tone, icon, `${STATUS_TEXT[status]}${comparison === undefined ? "" : ` (${COMPARISON_TEXT[comparison]})`}`)}</td>
    <td>${detail}${
      problems.length > 0 &&
      html`<details data-key="problems-${title}"><summary>${plural(problems.length, "place")}</summary><ul>${problems.map(
        ({ code, file, line, isNew }) => html`<li>${isNew && html`<strong>New:</strong> `}${code}${file !== undefined && html` ${fileLink(file, line)}`}</li>`,
      )}</ul></details>`
    }</td><td class="number">${durationMs === undefined ? "" : durationMs < 1000 ? `${durationMs} ms` : `${(durationMs / 1000).toFixed(1)} s`}</td></tr>`;
}

function renderHistory(runs: readonly MigrationRun[]): Markup {
  return html`<h2>Migration history (${runs.length})</h2>
    ${runs.length === 0 && html`<p>No migration was applied in this workspace yet.</p>`}
    ${runs.map((run) => {
      const restored = run.files.filter((file) => file.restored).length;
      const status = run.status === "applying" ? "interrupted" : run.status.replace("-", " ");
      return html`<details class="run" data-key="run-${run.id}"><summary><span class="title">${run.author && "Claude: "}Node.js ${run.source} to ${run.target}</span>
          <span class="muted">${new Date(run.createdAt).toLocaleString()}, ${status}, ${plural(run.files.length, "file")}${restored > 0 && `, ${restored} restored`}</span></summary>
        <div class="body">
          <p class="buttons">${run.status === "open" && button("Review Claude's changes", "reviewClaude", undefined, { primary: true })}${run.status === "applying" && button("Recover", "recover", undefined, { primary: true })}${
            run.status !== "applying" && restored < run.files.length && button("Roll back", "rollback", { runId: run.id })
          }${run.status !== "applying" && button("Delete from history", "deleteRun", { runId: run.id })}</p>
          ${run.created && run.created.length > 0 && html`<p>New files, which a rollback leaves alone: ${run.created.slice(0, MAX_FILES).map((file, index) => html`${index > 0 && ", "}${fileLink(file)}`)}</p>`}
          <table><thead><tr><th>File</th><th>Changes</th><th></th></tr></thead><tbody>${run.files.map((file) => {
            const argument = { runId: run.id, runFile: file.path };
            return html`<tr><td>${fileLink(file.path)}</td><td>${run.changes
              .filter((change) => change.file === file.path)
              .map((change) => html`<div>Line ${change.line}: ${change.title}</div>`)}</td>
              <td class="buttons">${button("Compare", "compare", argument, { title: `Compare ${file.path} with its snapshot` })}${
                file.restored ? "restored" : button("Roll back", "rollback", argument, { title: `Roll back ${file.path}` })
              }</td></tr>`;
          })}</tbody></table>
          <h3>Log</h3>
          <ol class="log">${run.events.map((event) => html`<li><span class="muted">${new Date(event.at).toLocaleString()}</span> ${event.message}</li>`)}</ol>
        </div></details>`;
    })}`;
}

function renderRules(all: DashboardInput["importedPacks"], teamFolder: string | undefined): Markup {
  const packs = all.filter((pack) => !pack.learned);
  const learned = all.filter((pack) => pack.learned);
  const items = (list: typeof all): Markup =>
    html`<ul>${list.map((pack) => html`<li><strong>${pack.title}</strong> <span class="muted">${pack.id}, ${pack.rules === 0 ? "known solution" : plural(pack.rules, "rule")}</span></li>`)}</ul>`;
  return html`<h2>Rule packs</h2>
    <p>CIMP contains rules for Node.js. You can add rules of your own from local files.</p>
    ${packs.length > 0 && items(packs)}
    ${learned.length > 0 && html`<details data-key="learned"><summary><span class="title">Learned from Claude (${learned.length})</span> <span class="muted">Used in every project</span></summary>${items(learned)}</details>`}
    <p class="buttons">${button("Import rule packs", "importRules")}${all.length > 0 && button("Remove a rule pack", "removeRules")}</p>
    <h3>Team</h3>
    ${
      teamFolder === undefined
        ? html`<p>Share your rules, and what Claude solved, through a folder that your team has in OneDrive, SharePoint or on a network drive.</p>
          <p class="buttons">${button("Select the team folder", "teamFolder")}</p>`
        : html`<p>Team folder: ${teamFolder}</p>
          <p class="buttons">${button("Share with team", "shareRules")}${button("Get team rules", "getTeamRules")}${button("Change the folder", "teamFolder")}</p>`
    }`;
}
