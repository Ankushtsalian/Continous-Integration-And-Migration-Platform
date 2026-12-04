# CIMP: Node.js Runtime Modernization

CIMP (Continuous Intelligence & Modernization Platform) is a VS Code extension that helps you move a Node.js application from its current Node.js version to any version you choose. It works entirely offline.

**Version 0.15.1 covers all five planned phases.** It detects your Node.js version, lets you select a target, creates a migration plan, proposes code and configuration changes, applies the ones you approve, validates the result with your own tools, and can roll everything back. A dashboard shows the whole migration on one page.

New to VS Code extensions? Start with [GETTING-STARTED.md](GETTING-STARTED.md).

## What it does

- **Detects the source version** from `package.json` (`engines`, `devEngines`, `volta`), `.nvmrc`, `.node-version`, `.tool-versions`, Dockerfiles, Docker Compose, CI configuration, and Serverless, AWS SAM and App Engine files. CI support covers GitHub Actions, GitLab, Azure Pipelines, CircleCI, Bitbucket and Travis.
- **Reports conflicts instead of guessing.** If files disagree, or declare only a range, CIMP shows the evidence and asks you to set the version.
- **Accepts any target version:** `22`, `22.15`, `22.15.0` or a codename such as `Jod`. For each target it shows support status, whether the release exists, whether it is installed on your machine, and which release lines lie in between.
- **Plans the migration** across every release in between, using 496 bundled rules:
  - Deprecated and removed APIs, changed behavior and defaults, removed command-line flags, and native addon compatibility.
  - Two strategies: **direct** (one upgrade) or **sequential** (a stop at each LTS release). You can compare them side by side.
  - Version declarations that must change, with proposed values.
  - Installed packages whose own `engines` range excludes the target.
  - What CIMP does not know, stated in every plan.
- **Finds affected code** with a JavaScript and TypeScript parser, not text search. 136 source rules recognize removed, deprecated and changed Node.js APIs through `require`, `import`, destructuring and aliases.
- **Proposes code changes** for 65 of those rules, for example `new Buffer('x')` to `Buffer.from('x')`. Each proposal has a before and after view, a risk, and its own approval. Comments and formatting outside the changed expression stay as they are.
- **Works in the editor.** Outdated code is underlined while you type, and the light bulb (`Ctrl+.`) updates one place or the whole file. `source.fixAll.cimp` does it on save.
- **Hands the rest to Claude Code.** One button prepares a short task list with a check that Claude repeats until everything is done. CIMP stays offline: you start Claude Code, which sends the code it reads to Anthropic.
- **Remembers what Claude found.** You agree to this once, before the first handover. Then a fix becomes an automatic change for every project, so Claude is asked only once. Fixes that differ in each place become a known solution for the next task list. Answers are kept until the code changes.
- **Proposes configuration changes** for version files, `package.json`, Dockerfiles, Compose, CI and deployment files. It replaces only the version number, and only where that changes exactly the intended declaration.
- **Applies approved changes safely.** It asks for confirmation, saves the original files outside the project, and changes all files or none.
- **Rolls back** a whole migration or single files. A file that you edited afterwards is reported and never overwritten. An interrupted migration is detected and can be undone.
- **Validates** syntax, remaining API use, dependencies, types, lint, build and tests, with the tools already in your project. Build and tests count only on the target Node.js version.
- **Leaves unsafe cases to you.** If CIMP cannot prove that a change keeps the meaning, it lists the place, the reason and what to do.
- **Shows everything in a dashboard:** versions and evidence, a chart of the changes in each release, breaking changes, proposals with approval, the plan, validation results and the migration history.
- **Accepts your own rules** from local JSON, JavaScript or TypeScript files. See [RULE-PACKS.md](RULE-PACKS.md).
- **Describes the project:** structure, development tools, Node.js runtime flags and likely native dependencies.

## Commands

| Command | Purpose |
| --- | --- |
| CIMP: Open Dashboard | See and control the whole migration on one page |
| CIMP: Analyze Workspace | Scan the project |
| CIMP: Refresh Analysis | Scan again and keep your selections |
| CIMP: Select Target Node.js Version | Choose or type a target; does not rescan |
| CIMP: Override Source Node.js Version | Set the source version yourself |
| CIMP: Clear Source Version Override | Return to the detected version |
| CIMP: Show Migration Plan | Open the plan for the selected strategy |
| CIMP: Select Migration Strategy | Choose direct or sequential |
| CIMP: Select Migration Scope | Limit the plan to runtime, configuration or dependencies |
| CIMP: Compare Direct and Sequential Plans | See both strategies side by side |
| CIMP: Approve All Low and Medium Risk Changes | Approve what is still undecided; high-risk changes need individual approval |
| CIMP: Preview Approved Changes | See all approved changes as diffs |
| CIMP: Prepare npm Install in a Terminal | Type `npm install` into a terminal for each package with an old lockfile. You start it |
| CIMP: Auto-Fix All Changes | Approve and apply every automatic change of every risk in one step, after one confirmation |
| CIMP: Apply Approved Changes | Write the approved changes to your files, after confirmation |
| CIMP: Validate Project | Choose and run checks |
| CIMP: Show Validation Report | Open the results |
| CIMP: Show Validation Output | Open the output of the tools that ran |
| CIMP: Roll Back Migration | Restore the files of a migration |
| CIMP: Recover Interrupted Migration | Restore or keep files after a crash |
| CIMP: Import Rule Packs | Add your own rules from local files |
| CIMP: Remove Rule Pack | Remove imported rules |
| CIMP: Show Discovery Report | Open the full report |
| CIMP: Show Output | Open the log |

To preview, approve, reject or reset a single change, use the **Code changes** and **Configuration changes** sections of the CIMP view. To compare a migrated file with its original or restore it, or to delete a migration from the history, use **Migration history**. The dashboard has the same controls.

## How to read a plan

| Group | Meaning |
| --- | --- |
| Automatic code changes | Proposals for you to preview and decide on |
| Code to change by hand | Places in your code that CIMP found but cannot change safely |
| Found in this project | A project file or your code shows that the change applies |
| Needs your review | CIMP cannot decide, for example because it depends on your servers, or only a property name matches |
| Not checked | CIMP has no source rule for it, or could not read every source file. Check these yourself |
| Checked, no use found | CIMP looked and found no direct use. Installed packages and computed names are not covered |

## How to read a validation

| Result | Meaning |
| --- | --- |
| Passed | The check ran and found no problem. It does not prove that the application works |
| Failed | The check found a problem, could not finish, or the tool is broken |
| Warning | Look at the detail. The check found something that may matter, or could not see everything |
| Not available | Not checked, for example because the target Node.js version is not installed |
| Manual verification required | Only you can check it, or you did not select it |

## Safety

- CIMP makes no network requests and sends no telemetry.
- It changes files only when you run **Auto-fix**, **Apply Approved Changes** or a rollback, and confirm. A Quick Fix changes the open editor, and you save it. A handover to Claude Code creates the folder `.cimp`, and Claude's own changes are not part of a CIMP rollback. It changes only existing files in the open folder, and refuses if a file differs from what you reviewed.
- Original files and the history are kept in VS Code's storage folder for CIMP on your computer, outside the project. They are copies of your source code. They stay there until you delete the migration from the history.
- It never opens files that may hold secrets, such as `.env`, `.npmrc` and private keys. This includes source files named like `secrets.js` or `credentials.ts`, and everything in folders named `secrets` or `credentials`. It lists them by name only.
- It opens the JavaScript and TypeScript files of the analyzed packages, except type declarations, minified files, build output and `node_modules`. Code is parsed, never run. Reports and logs name files, lines and APIs, but never quote your code.
- Apart from source files, it opens only the configuration files listed above, each analyzed `package.json`, and the npm or pnpm lockfiles. For an npm 6 lockfile, or without a readable one, it also opens the `package.json` and `binding.gyp` of installed packages in `node_modules`.
- It never installs packages. The **Run npm install** and **Run npm rebuild** buttons only type the command into a terminal. If you press Enter, npm itself uses the network.
- During an analysis it runs one program: `node --version`, using the Node.js on your `PATH`. It will not run one that is inside the workspace, on a network share, or a version-manager shim.
- A validation runs the project tools and scripts that you select, and nothing else. CIMP sets npm, Yarn and Corepack to offline so that they do not download packages. **Your own scripts can still use the network and write files**, exactly as if you ran them in a terminal.
- Tool output appears only in the **CIMP Validation** output. Reports and logs hold counts, exit codes, error codes, and the files and lines they belong to.
- Imported rule packs are read as data and never run. They apply to every project until you remove them.
- The dashboard loads only two files that are part of CIMP. It cannot connect to anything, and can start only a fixed list of CIMP commands.

## Known limits

- Source analysis looks at one file at a time. It does not follow an API that one of your files passes to another, and it does not see computed names such as `util[name]`.
- Many changes in Node.js behavior have no source rule and are listed as not checked.
- Source files over 1 MB, and files with syntax the parser does not accept, such as Flow types, are skipped and listed in the discovery report.
- These configuration changes are left to you: version ranges such as `>=14 <16`, CI matrices, images pinned by digest, codenames such as `lts/fermium`, runtime flags, and `@types/node`, which needs your package manager.
- CIMP cannot check whether a Docker tag exists or a provider supports a runtime.
- In a sequential plan, changes are applied one stage at a time. A change for a later stage can be applied earlier if its new code works at the next stop. After a stage, clear the kept source version to start the next one.
- The kept source version is forgotten when VS Code reloads. Then set the source version yourself to see the remaining changes.
- Files that are not UTF-8 or UTF-16 cannot be changed automatically.
- Validation needs npm next to the Node.js runtime for scripts. The check of installed packages needs a `package-lock.json`.
- Automatic changes do not convert between CommonJS and ES modules.
- Jenkinsfiles, reusable workflow inputs and values that come from outside a file are reported as unresolved.
- Plans cover upgrades only, not downgrades.
- Knowledge of behavior changes is a reviewed selection for Node.js 10 to 26, not every changelog entry. Deprecations cover Node.js 4 to 26, and removed flags 13 to 26.
- Runtime flags are found in `package.json` scripts and Dockerfiles, not in shell scripts or server settings.
- Yarn lockfiles do not record supported Node.js versions, so only direct dependencies installed in `node_modules` are checked. An npm 6 lockfile is complete only if its packages are installed.
- A package whose `engines` range allows the target is not proven to work on it.
- All packages of the open folder are analyzed together, with one source version. Packages in folders for tests, fixtures, examples and templates are left out.
- Release data is a snapshot from 2026-12-04. Newer versions are accepted but marked as unconfirmed.
- Selections and decisions are kept until the VS Code window is closed or reloaded.

## Develop

You need Node.js 22 or later and VS Code 1.90 or later.

```powershell
npm install           # once; the only step that uses the network
npm test              # build, then unit, fixture and offline tests
npm run test:vscode   # smoke test in your installed VS Code
npm run package       # creates cimp-0.15.1.vsix
```

Press `F5` to open an Extension Development Host with CIMP loaded.

To add rules, put a JSON rule pack in `migration-rules/node`; no code change is needed. `compatibility/runtime-behavior.json` is maintained by hand. `compatibility/runtime-behavior-10-14.json`, `compatibility/runtime-behavior-26.json` and the packs in `source-rules` are also maintained by hand. Each source rule needs a folder in `test/fixtures/source-rules` with `input`, `negative` and, if it proposes changes, `expected` files. The other packs are generated. `test/fixtures/end-to-end` has complete projects before and after a migration.

To update the generated data, download the files named at the top of `scripts/build-release-lines.mjs` and `scripts/build-knowledge.mjs`, and run both scripts. See `CIMP-Architecture.md` in the source folder for the design.
#   c i m p _  
 #   c i m p _  
 