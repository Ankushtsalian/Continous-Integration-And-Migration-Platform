# CIMP: Node.js Runtime Modernization

**Move a Node.js application to any newer Node.js version, safely and offline, from inside VS Code.**

CIMP (Continuous Intelligence & Modernization Platform) is a VS Code extension. It detects which Node.js version your project uses, plans the upgrade to the version you choose, fixes affected code and configuration, validates the result with your own tools, and can roll everything back.

![VS Code](https://img.shields.io/badge/VS%20Code-1.90%2B-007ACC?logo=visualstudiocode)
![Node.js](https://img.shields.io/badge/Node.js-4%20to%2026-339933?logo=nodedotjs)
![Offline](https://img.shields.io/badge/network-none-success)
![Rules](https://img.shields.io/badge/rules-496-blue)

New to VS Code extensions? Start with **[GETTING-STARTED.md](GETTING-STARTED.md)**.

## Contents

- [Highlights](#highlights)
- [Quick start](#quick-start)
- [How a migration works](#how-a-migration-works)
- [Claude Code and the team folder](#claude-code-and-the-team-folder)
- [Rules you can trust](#rules-you-can-trust)
- [Commands](#commands)
- [Reading the results](#reading-the-results)
- [Safety](#safety)
- [Known limits](#known-limits)
- [Development](#development)
- [Documentation](#documentation)

## Highlights

| | |
| --- | --- |
| **Offline** | No network requests and no telemetry. Code is parsed, never run. |
| **Knows Node.js** | 496 bundled rules for deprecated and removed APIs, changed behavior and defaults, removed flags and native addons. |
| **Understands code** | 166 source rules find Node.js APIs with a real JavaScript and TypeScript parser, through `require`, `import`, destructuring, aliases and across files. |
| **Fixes code** | 75 rules propose automatic changes, for example `new Buffer('x')` to `Buffer.from('x')`. Every deprecation that can appear in code has an automatic fix or a known solution. |
| **Proves its fixes** | No automatic fix without evidence: each one must give the expected code for its examples, and leave the same text alone where it is not the Node.js API. |
| **Safe to try** | Applies only what you approve, keeps the original files, and rolls back a whole migration or single files. |
| **Tests what changed** | Runs only the tests that load the files that Auto-fix or Claude changed, with Jest, Vitest, Mocha or the Node.js test runner. |
| **Learns** | What Claude Code solves once becomes an automatic fix for every project of your team. |

## Quick start

1. Install the extension: in VS Code, open **Extensions**, select **...** > **Install from VSIX...** and choose `cimp-<version>.vsix`.
2. Open your Node.js project and run **CIMP: Open Dashboard**.
3. Select a target version, such as `22`, `22.15.0` or `Jod`.
4. Review the plan, then select **Auto-fix**, or approve changes one by one and select **Apply Approved Changes**.
5. Run **CIMP: Validate Project**. If you do not like the result, run **CIMP: Roll Back Migration**.

## How a migration works

```text
Detect  ─►  Plan  ─►  Change  ─►  Validate  ─►  Keep or roll back
```

### 1. Detect

CIMP reads the Node.js version from `package.json` (`engines`, `devEngines`, `volta`), `.nvmrc`, `.node-version`, `.tool-versions`, Dockerfiles, Docker Compose, CI files (GitHub Actions, GitLab, Azure Pipelines, CircleCI, Bitbucket, Travis) and Serverless, AWS SAM and App Engine files. If they disagree, CIMP shows the evidence and asks you instead of guessing.

It also describes the project: structure, development tools, runtime flags and likely native dependencies.

### 2. Plan

- Accepts any target version, and shows its support status, whether it exists, and whether it is installed on your machine.
- Covers every release in between, with two strategies: **direct** (one upgrade) or **sequential** (a stop at each LTS release that needs a fix, one step at a time). You can compare them side by side.
- Lists version declarations to change, installed packages whose `engines` exclude the target, and what CIMP does not know.

### 3. Change

- **Code:** each proposal has a before and after view, a risk, a confidence with its reason, and its own approval. Formatting and comments outside the changed expression stay as they are.
- **Configuration:** version files, `package.json`, Dockerfiles, Compose, CI and deployment files. Only the version number changes.
- **In the editor:** outdated code is underlined while you type. The light bulb (`Ctrl+.`) fixes one place or the whole file, and `source.fixAll.cimp` does it on save.
- **One path only:** right-click a file or folder and select **CIMP: Scan File or Folder**.
- Changes are written to all files or to none, after one confirmation. Removed functions such as `crypto.createCipher()` are replaced by code with the same result, so existing encrypted data stays readable.

### 4. Validate

Syntax, remaining API use, dependencies, types, lint, build and tests, with the tools already in your project. Build and tests count only on the target Node.js version. Run **Check Before Migration** first, and CIMP tells new failures from old ones.

**Tests of changed files.** After Auto-fix and in **Review Claude's Changes**, select **Test Changed Files** to run only the test files that load a changed file, directly or through other files. The dashboard section **Tests of changed files** lists them and runs them again. CIMP uses the runner that your `test` script names or that is installed: Jest, Vitest, Mocha or the Node.js test runner. The full validation report stays as it was.

### 5. Keep or roll back

Original files are kept outside the project. A rollback never overwrites a file that you edited afterwards, and an interrupted migration can be recovered.

## Claude Code and the team folder

What CIMP cannot change safely can go to [Claude Code](https://claude.com/claude-code).

1. Select **Fix ... open issues with Claude** in the dashboard. CIMP first offers its own automatic fixes, which cost nothing.
2. CIMP writes a short task list and a check program into the **team folder**, and opens Claude Code. Your project gets no extra files.
3. Claude works until the check prints `DONE`, and writes down every reusable fix. Before `DONE`, the check runs the tests that load the files Claude changed, and tests that failed after Auto-fix are on the task list.
4. CIMP tests each fix on its examples and on variants of its own (see [Rules you can trust](#rules-you-can-trust)), saves it, and shares it. From then on it is an automatic fix for everyone, so Claude is asked only once.
5. **Review Claude's Changes** shows every difference and lets you test the changed files, validate, keep or roll back.

Entries marked **Needs your review** can be closed once you have read them: **Reviewed** on one entry, or **Mark N as reviewed** for all entries of the current stage. Closed entries no longer go to Claude, and **Open again** brings them back. Reviews are kept in the team folder, so the whole team sees the same decisions.

The team folder is any folder that your team synchronizes, for example in OneDrive or SharePoint. Select it with **CIMP: Select Team Rules Folder**: pick it in your OneDrive, or paste its OneDrive or SharePoint link and CIMP finds the synchronized folder.

```text
<team folder>/
├── learned_DEP0053_02f77de5236d-97feb15a.json   ← shared rule packs
├── acme-rules-1a2b3c4d.json
└── projects/
    └── my-api-8a4d28bc/                          ← one folder for each project
        ├── tasks.md
        ├── check.cjs
        ├── lessons.md
        ├── learned.json
        └── reviewed-14.21.3-to-22.15.0.md        ← entries that people closed
```

The team folder is the source of truth. Its rules come to you **by themselves**: at startup, after each analysis, a few seconds after the folder changes, when you come back to VS Code, and every 5 minutes. Your own rules and what Claude solved go into it **only when you choose Share with team**. An empty or partly synchronized folder never removes your rules. See [RULE-PACKS.md](RULE-PACKS.md#share-rules-with-your-team).

> [!NOTE]
> CIMP itself stays offline. Claude Code sends the code it reads to Anthropic and uses your Claude plan. Everyone who can open the team folder can read the task lists: they name files and lines, but contain no code.

## Rules you can trust

CIMP holds its own rules, your rule packs and what Claude learned to the same three principles:

1. **A rule says what changed, why and when**: a description, the releases that have the change, and references. A rule without them is refused.
2. **A fix understands the code, not the text.** Names are followed to their module through imports, aliases and files. A name that the code declares itself is not the Node.js API.
3. **Every automatic fix has evidence.** It must turn each `before` example into exactly `after`, every fix of a rule needs an example that uses it, and it must leave listed `unchanged` code alone. CIMP also makes its own **context checks**: it puts the module into a file of the project, the global into a local variable, and the code into a comment. A fix that changes any of them is refused.

The confirmation before an import says what the fixes were tested on. See [RULE-PACKS.md](RULE-PACKS.md#three-rules-that-every-pack-meets).

## Commands

All commands start with **CIMP:** in the Command Palette (`Ctrl+Shift+P`).

<details>
<summary><strong>Analysis and planning</strong></summary>

| Command | Purpose |
| --- | --- |
| Open Dashboard | See and control the whole migration on one page |
| Analyze Workspace | Scan the project |
| Refresh Analysis | Scan again and keep your selections |
| Scan File or Folder | See and fix only what the migration changes in one path |
| Select Target Node.js Version | Choose or type a target. Does not scan again |
| Override Source Node.js Version | Set the source version yourself |
| Clear Source Version Override | Return to the detected version |
| Show Migration Plan | Open the plan for the selected strategy |
| Select Migration Strategy | Choose direct or sequential |
| Select Migration Scope | Limit the plan to runtime, configuration or dependencies |
| Compare Direct and Sequential Plans | See both strategies side by side |
| Show Discovery Report | Open the full report |

</details>

<details>
<summary><strong>Changes, validation and rollback</strong></summary>

| Command | Purpose |
| --- | --- |
| Approve All Low and Medium Risk Changes | Approve what is still undecided. High-risk changes need their own approval |
| Preview Approved Changes | See all approved changes as diffs |
| Auto-Fix All Changes | Approve and apply every automatic change after one confirmation |
| Apply Approved Changes | Write the approved changes to your files, after confirmation |
| Prepare npm Install in a Terminal | Type `npm install` into a terminal for each package with an old lockfile. You start it |
| Check Before Migration | Run the project's checks before any change, to compare with later |
| Validate Project | Choose and run checks |
| Run Tests of Changed Files | Run only the tests that load the files that Auto-fix or Claude changed |
| Show Validation Report | Open the results |
| Show Validation Output | Open the output of the tools that ran |
| Roll Back Migration | Restore the files of a migration |
| Recover Interrupted Migration | Restore or keep files after a crash |
| Fix Open Issues with Claude | Hand what CIMP cannot change safely to Claude Code |
| Review Claude's Changes | See what changed since the handover, then test, validate, keep or roll back |

</details>

<details>
<summary><strong>Rules and team</strong></summary>

| Command | Purpose |
| --- | --- |
| Import Rule Packs | Add your own rules from local JSON, JavaScript or TypeScript files. Fixes must pass their evidence checks |
| Save Fixes That Claude Found | Test and keep the fixes in a `learned.json` that came from somewhere else |
| Remove Rule Pack | Remove imported rules |
| Select Team Rules Folder | Choose the folder that your team shares |
| Share Rules with Team | Put your rules and what Claude solved into the team folder. Nothing goes there without it |
| Get Team Rules Now | Take over the team's rules at once. CIMP also does it by itself |
| Show Output | Open the log |

</details>

Single changes can be previewed, approved, rejected or reset in the **Code changes** and **Configuration changes** sections of the CIMP view, or in the dashboard.

## Reading the results

<details>
<summary><strong>Plan</strong></summary>

| Group | Meaning |
| --- | --- |
| Automatic code changes | Proposals for you to preview and decide on |
| Code to change by hand | Places that CIMP found but cannot change safely |
| Found in this project | A project file or your code shows that the change applies |
| Needs your review | CIMP cannot decide, for example because only a property name matches |
| Not checked | No source rule, or not every source file could be read. Check these yourself |
| Checked, no use found | No direct use found. Installed packages and computed names are not covered |

</details>

<details>
<summary><strong>Validation</strong></summary>

| Result | Meaning |
| --- | --- |
| Passed | The check ran and found no problem. It does not prove that the application works |
| Failed | The check found a problem, could not finish, or the tool is broken |
| Warning | The check found something that may matter, or could not see everything |
| Not available | Not checked, for example because the target Node.js version is not installed |
| Manual verification required | Only you can check it, or you did not select it |

After **Check Before Migration**, failures are also marked **new** or **as before**. If a tool does not name its problems, as most test runners do not, CIMP can say that it failed before, but not whether the same tests fail.

</details>

<details>
<summary><strong>Confidence</strong></summary>

| What CIMP sees | Effect |
| --- | --- |
| Only a name matches | Low confidence |
| No test file loads the changed file | At most medium confidence |
| A fix failed where it did not fail before | Low confidence and high risk, until it passes more often than it fails |
| A fix learned from Claude passed in 3 migrations, never failed, and tests load the file | High confidence, and medium instead of high risk |

A fix passes only if the tests ran on the target version, load the changed file through `import` or `require`, and the file is exactly as CIMP wrote it. CIMP does not measure coverage.

</details>

## Safety

- **No network.** CIMP makes no network requests and sends no telemetry. It never installs packages: the npm buttons only type the command into a terminal.
- **Changes only with your confirmation**, through **Auto-fix**, **Apply Approved Changes** or a rollback. A Quick Fix changes the open editor, and you save it.
- **Originals stay on your computer**, in VS Code's storage folder for CIMP, until you delete the migration from the history.
- **Secrets are never opened.** Files such as `.env`, `.npmrc`, private keys, `secrets.js` and folders named `secrets` or `credentials` are listed by name only.
- **Code is parsed, never run.** Reports and logs name files, lines and APIs, but never quote your code.
- **One program during analysis:** `node --version`, from your `PATH`. Never one inside the workspace, on a network share, or a version-manager shim.
- **Validation runs only the tools and scripts you select**, with npm, Yarn and Corepack set to offline. Your own scripts can still use the network and write files, as in a terminal.
- **Rule packs are data.** Imported and shared packs are read and checked, never run.
- **The dashboard** loads only files that are part of CIMP, cannot connect to anything, and can start only a fixed list of CIMP commands.

## Known limits

<details>
<summary>Show the known limits</summary>

- APIs are followed between files only through relative paths and plain exports such as `exports.x = util.x`. Not through path aliases, monorepo packages, wrapper functions or computed names such as `util[name]`.
- Many changes in Node.js behavior have no source rule and are listed as not checked. Behavior knowledge is a reviewed selection for Node.js 10 to 26, deprecations cover 4 to 26, and removed flags 13 to 26.
- Source files over 1 MB and syntax that the parser does not accept, such as Flow, are skipped and listed.
- Left to you: version ranges such as `>=14 <16`, CI matrices, images pinned by digest, codenames such as `lts/fermium`, runtime flags and `@types/node`.
- CIMP cannot check whether a Docker tag exists or a provider supports a runtime.
- Plans cover upgrades only. Automatic changes do not convert between CommonJS and ES modules.
- Files that are not UTF-8 or UTF-16 cannot be changed automatically.
- Functions that a fix adds are not added to TypeScript files.
- Jenkinsfiles, reusable workflow inputs and values from outside a file are reported as unresolved.
- Runtime flags are found in `package.json` scripts and Dockerfiles, not in shell scripts or server settings.
- Yarn lockfiles do not record supported Node.js versions, so only installed direct dependencies are checked. Validation needs npm next to the Node.js runtime, and the package check needs a `package-lock.json`.
- A package whose `engines` allow the target is not proven to work on it.
- Tests of changed files are found by what files load, not by measured coverage. At most 100 test files run at once; the rest are named. Other test runners are not supported.
- Context checks show that a fix looks at what a name means. They do not prove that the new code behaves exactly like the old one; the examples and your tests do that.
- All packages of the open folder are analyzed with one source version. Test, fixture, example and template folders are left out.
- CIMP cannot tell who edited a file. Until you select **Keep Changes**, your own edits count as changes since the handover to Claude. Files that Claude created are not deleted by a rollback. Before a handover, files are saved up to 20 MB each and 200 MB together.
- In a sequential plan, changes are applied one stage at a time. After a stage, clear the kept source version to start the next one.
- Selections and the kept source version are forgotten when the VS Code window is closed or reloaded.
- Release data is a snapshot from 2026-12-04. Newer versions are accepted but marked as unconfirmed.

</details>

## Development

Requires Node.js 22 or later and VS Code 1.90 or later.

```bash
npm install           # once; the only step that uses the network
npm test              # build, then unit, fixture and offline tests
npm run test:vscode   # smoke test in your installed VS Code
npm run package       # creates cimp-<version>.vsix
```

Press `F5` to open an Extension Development Host with CIMP loaded.

**Adding knowledge.** Put it into the bundled packs, so that migrations need no assistant later:

- A detector and a fix in `migration-rules/node/source-rules/api-usage.json` or `deprecations.json`, or else a known solution in the `solutions` of `deprecations.json`. A test fails for any deprecation in code that has neither.
- Each source rule needs a folder in `test/fixtures/source-rules/<rule id>` with `input`, `negative` and, if it proposes changes, `expected` files. These are the evidence of a built-in fix: `test/unit/fixEvidence.test.cjs` fails if `input` does not use every fix of the rule, or if a fix changes a context check.
- Rule packs in `migration-rules/node` need no code change. `compatibility/runtime-behavior*.json` and the packs in `source-rules` are maintained by hand. The other packs are generated: download the files named at the top of `scripts/build-release-lines.mjs` and `scripts/build-knowledge.mjs`, and run both scripts.
- `test/fixtures/end-to-end` has complete projects before and after a migration.

To share knowledge after a release, put rule packs into the team folder instead.

**Updating the documentation.** Edit the Markdown files. `CIMP-Architecture.html` and `CIMP-Architecture.pdf` are built from `CIMP-Architecture.md` with `node scripts/build-docs.mjs --pdf`. The script runs offline: it reuses the style sheet and the Mermaid bundle of the current HTML file, and prints the PDF with an installed Edge or Chrome. Without `--pdf` it only writes the HTML.

## Documentation

| Document | For |
| --- | --- |
| [GETTING-STARTED.md](GETTING-STARTED.md) | A first migration, step by step |
| [RULE-PACKS.md](RULE-PACKS.md) | Writing your own rules and sharing them with your team |
| [CIMP-Architecture.md](CIMP-Architecture.md) | How CIMP is built |
| [CIMP-Executive-Brief.md](CIMP-Executive-Brief.md) | What CIMP does and why it matters, with a 5-minute demo |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |
| [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) | Licenses of bundled software and data |
