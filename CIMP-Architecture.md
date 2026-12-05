# CIMP Architecture Overview

## 1. Purpose

CIMP (Continuous Intelligence & Modernization Platform) is a fully offline VS Code extension for moving Node.js applications from one Node.js runtime version to any other. Framework migrations (React, Next.js, Express) are out of scope.

Sections 2, 3, 5 and 6 describe the complete target design. Sections 4 and 8 describe what is implemented; section 9 lists the phases.

The architecture separates:

- **VS Code presentation**: Commands, sidebar, and dashboard
- **Migration orchestration**: Project discovery, planning, execution, and reporting
- **Independent migration services**: Detection, AST transformation, dependency analysis, validation, and rollback
- **Local data**: Project files and bundled/imported migration rules

The core migration engine must not import VS Code APIs so it can later be reused by a CLI.

## 2. High-Level Architecture

```mermaid
flowchart TB
    subgraph VS["VS Code Extension"]
        CMD["Commands"]
        SID["Activity Bar and Sidebar"]
        WV["Migration Dashboard Webview"]
        PV["Preview and Confirmation UI"]
    end

    subgraph AD["VS Code Adapters"]
        CP["Command Providers"]
        TP["Tree/Provider Services"]
        WP["Webview Provider"]
    end

    subgraph CORE["Core Migration Engine"]
        DA["Project Discovery"]
        VD["Version Detection"]
        MP["Migration Planner"]
        ME["Migration Executor"]
        VA["Validation Engine"]
        RM["Rollback Manager"]
    end

    subgraph SERVICES["Supporting Services"]
        AST["AST Codemod Engine"]
        DR["Migration Rule Registry"]
        DP["Dependency Analyzer"]
        SM["Snapshot Manager"]
        CT["Change Tracker"]
        LOG["Structured Logger"]
    end

    subgraph LOCAL["Local Resources"]
        WS["Authorized Workspace"]
        RF["Bundled/Imported Rule Packs"]
        TL["Installed Project Tools"]
    end

    CMD --> CP
    SID --> TP
    WV --> WP
    PV --> WP

    CP --> ME
    TP --> DA
    WP --> MP
    WP --> ME

    ME --> DA
    ME --> VD
    ME --> MP
    ME --> AST
    ME --> DP
    ME --> VA
    ME --> RM

    DR --> MP
    DR --> AST
    SM --> RM
    CT --> RM

    DA --> WS
    AST --> WS
    VA --> WS
    VA --> TL
    DR --> RF
```

## 3. Module Responsibilities

| Module | Responsibility |
|---|---|
| VS Code commands | Start analysis, migration, preview, apply, and rollback actions |
| Sidebar and webview | Display project information, plans, diffs, progress, validation, and history |
| Project discovery | Read project structure and configuration without modifying files |
| Version detection | Detect versions and preserve evidence or report conflicts |
| Migration planner | Match rules and calculate sequential migration steps |
| Rule registry | Load, validate, find, and execute local migration rules |
| AST codemod engine | Parse source, transform syntax/APIs, and generate code |
| Dependency analyzer | Inspect manifests and lockfiles using local information |
| Validation engine | Run locally available syntax, type, lint, test, and build checks |
| Snapshot manager | Preserve original file state before migration |
| Change tracker | Record individual approved modifications |
| Rollback manager | Restore all or selected migrated files safely |

## 4. Core Interfaces (implemented)

User interfaces depend on one class, `MigrationSession`. It depends on ports declared in `src/core/contracts.ts`.

```mermaid
flowchart LR
    UI["Dashboard, sidebar, commands, reports"] --> MS["MigrationSession"]
    MS --> PD["ProjectDiscoverer"]
    MS --> VD["SourceVersionDetector"]
    MS --> RP["LocalRuntimeProbe"]
    MS --> TA["TargetAssessor"]
    PD --> WF["WorkspaceFiles (read guard)"]
    VD --> WF
    VD --> CP["Configuration parsers"]
    VD --> RC["ReleaseCatalog"]
    TA --> RC
    RC --> DATA["release-lines.json"]
    MS --> PL["MigrationPlanner"]
    PL --> TA
    PL --> RR["RuleRegistry"]
    PL --> DE["Project detectors"]
    PL --> CC["Configuration and dependency analysis"]
    RR --> PACKS["Rule packs and source rule packs"]
    KB["KnowledgeBase"] --> RR
    KB --> IP["Imported packs"]
    MS --> SA["SourceAnalyzer"]
    SA --> WF
    SA --> RR
    MS --> EX["MigrationExecutor"]
    EX --> WW["WorkspaceWriter (write guard)"]
    EX --> ST["RunStore (snapshots outside the project)"]
    MS --> PV["ProjectValidation"]
    PV --> PR["Process runner"]
```

- **`MigrationSession`** publishes immutable state. It caches the analysis, so changing versions, strategy or scope never rescans the project.
- **`WorkspaceFiles`** is the only way the core reads file content. It enforces the workspace boundary, secret-file exclusion and size limits.
- **Configuration parsers** are pure functions from text to version declarations. They know file formats, not version rules.
- **`SourceVersionDetector`** compares declarations as semver ranges. Two that cannot both be true are a conflict, and then no version is chosen. Hints (`@types/node`, the local runtime) never decide.
- **`ReleaseCatalog`** annotates versions with release facts. It does not limit which source and target can be combined.

- **`MigrationPlanner`** is a pure function from an analysis and a version pair to both plans and their comparison.
- **`RuleRegistry`** holds all rules. It rejects duplicate ids, unknown references and circular requirements when it loads. It returns the applicable rules in order, without superseded ones, and reports conflicts.
- **Project detectors** decide whether a rule affects the project, with one detector per detection kind. Rules choose a kind, so a new rule needs no code.

### Source analysis

`SourceCodeAnalyzer` runs once per analysis, for every source rule. Its result does not depend on the selected versions, so changing the target needs no new scan. For each file:

1. **Filter.** A file that contains none of the words the rules look for is not parsed. For a member of a module, it must contain both names. Results are kept in memory for files whose content did not change.
2. **Parse.** The TypeScript compiler parses the file and binds its names, in memory, without type libraries or other files.
3. **Resolve.** `NodeApiResolver` follows a name to the built-in module it comes from. It handles shadowing, aliases, destructuring and both module systems. It gives up on anything that is reassigned or computed.
4. **Match and fix.** A rule names an API, optional conditions on the call, and one of a fixed set of fix actions. Rules contain no code, so a new rule needs no change to the engine. A fix that cannot be proven safe returns a reason, which becomes a manual task.
5. **Verify.** Edits replace only the changed text. The combined result is parsed again, and if it is not valid, every proposal for that file becomes a manual task.

### APIs that pass through several files

`readExports` lists what a file only passes on, such as `exports.isArray = util.isArray`, `module.exports = require("util")` or `export * from "util"`. It gives up on exports that only running the code would show. `ModuleGraph` connects relative imports and follows a name through any number of files to the Node.js module.

- If a file names the API to export it, that file is reported and changed, and the usage lists the places that use it (`usedIn`). If files pass on only the module, the place that names the API is changed.
- Such a change lists the files it relies on with their hashes. The executor refuses it if one of them differs.
- Results for files that use passed-on APIs are kept only while no exporting file changes.

The same graph says which files a test file loads, and which files use a place that Claude has to fix.

A `CodeChange` holds text edits, the hash of the file it was made for, risk, confidence, and the releases that first had the replacement. The planner offers it in the first stage whose release has the replacement. Configuration changes have the same form, so review, preview and execution treat both alike.

`MigrationSession` holds the decisions. A change starts as pending. A high-risk change is approved only if the caller confirms it by id, which the core enforces and not only the user interface. Auto-fix approves and applies in one step: one dialog lists all files and names each high-risk change (up to 15). The id of a change contains the file hash, so a decision never carries over to edited code. A preview reads the file again and refuses if the hash differs.

A file that cannot be read or parsed is reported, and while one exists, or the scan was incomplete, no source rule is reported as `not-found`.

### Workspaces with several packages

All packages are analyzed together, except those in folders for tests, fixtures, examples and templates. Findings, code changes, configuration changes and dependencies cover all of them, and validation runs each package's scripts in its own folder. The root decides the source version. Only if it declares none do the packages decide, and they can conflict. If a package declares an older version than the source version, the plan says so.

An npm 5 or 6 lockfile holds only names and versions. The installed manifests in `node_modules` supply the rest, and the inventory counts as complete only if every required package is installed in the locked version.

### Hints in the editor

`TeamFolder` reads and writes a folder that another program synchronizes, with one rule pack in each file. `planSync` compares it with the packs of this computer and with the last version that both sides had in common, so it can tell which side changed or removed a pack. If both changed, the newer one wins. `syncWithTeam` carries the plan out, and `TeamRules` runs it at the start, after an analysis, after a change on either side (a folder watcher and `KnowledgeBase.onDidChange`) and every 5 minutes, one run at a time. While the session must not change rules, only the folder changes. An empty, missing or partly unreadable folder never counts as removed rules. `KnowledgeBase.inspectShared` checks each pack on its own and tests learned fixes on their example again. The setting has the scope `machine`, so a project cannot choose the folder.

`scanPath` limits the state to the findings and changes of one file or folder, and the dashboard shows them in its usual lists. It reads nothing itself: the command `cimp.scanPath` refreshes the project analysis first, because versions and cross-file links decide what one file needs, and unchanged files come from the cache. `toScanPath` accepts only paths inside the open folder. The dashboard keeps the path and renders the result from the state, so it follows every Auto-fix and rollback. A handover to Claude can be limited in the same way. The first line of its task list names the path, so the check looks only there. These lists are called `path-*.md`, and `readAnswers` does not read them, because an answer about one path says nothing about the rest of the project.

`MigrationAssistant` analyzes the text of open files with the same rules as the project analysis. `createHints` keeps the uses that matter for the selected plan and offers a change only if its result works at the current stage. A Quick Fix is an edit of the open editor: the developer starts it, can undo it, and saves it. It is the only place that creates a `WorkspaceEdit`. Only files that the project analysis reads are checked, so secret files and other folders stay out. `source.fixAll.cimp` leaves out high-risk changes, because it can run on every save.

A match that is only possible can have an automatic change if the change is high risk. Auto-fix then names it in its question.

### Confidence

`assessChange` decides how far a change can be trusted in this project: how it was matched, whether a test file loads the file, and how the same fix did before. It returns the change with its final risk and confidence, so everything that depends on the risk, such as separate approval, follows from it.

`recordOutcomes` adds the result of a validation to each applied change. `verified` needs passing tests on the target runtime that load the file, and a file with exactly the content that CIMP wrote. `failed` means that types, build or tests fail that did not fail before. All unverified changes of a run are then suspects, and a later validation clears the innocent ones. `readExperience` counts the outcomes of all workspaces by `fixKey`, which contains a hash of the rule, so experience never carries over to another fix. There is no second store: experience is read from the run records.

Only learned fixes can lose their high risk, because theirs is a default. For a bundled or imported rule, a person chose it.

### Handover to Claude Code

`cimp.fixWithClaude` hands over what CIMP cannot change: known places without an automatic change, and every change without a check. Warnings and notes come last and have shorter texts. CIMP makes no request. It writes the task list into `handoverFolder(teamFolder, workspaceRoot)`, a folder for each project in the team folder, and opens Claude Code with a prompt that the developer sends. Nothing is written into the project, and a handover needs a team folder. The check program receives the project root and the full path of the task list.

- `createTaskList` writes one line for each task, with places and without source code. Only the first stage of the plan is included. The prompt only points to the file, so progress is in the file and survives a shortened conversation.
- `check.cjs` starts `dist/check.js`, which analyzes the source again with the same rules. It prints the next task, ticked tasks whose certain matches are still in the code, and syntax errors in edited files. It ends with `DONE`. For tasks without a source rule it can only trust the ticked box.
- On a Node.js version before 20, the check runs on the runtime of VS Code.
- `TaskFolder` is the only code that creates files in a project.
- `readAnswers` reads the ticked boxes of earlier lists during each analysis. An answer counts for the same versions only, and not if the code still has a certain match. Source files that are newer than the list make an answer outdated, and the next list names them. This uses file times, so an edit made before the last change of the list is not noticed.

`HandoverTracker` saves the known files before a handover as a run with the status `open`. Each analysis compares them with the disk and updates the list of changed, deleted and new files. The run becomes `applied` when the developer keeps the changes, when CIMP writes files itself, or after a day. From then on the normal conflict rules protect later edits. Originals of unchanged files are then deleted.

### Learned fixes

Claude can write reusable fixes to `learned.json` next to the task list. After `LessonKeeper` saves them, `TeamRules.publish` writes them into the team folder without a question, unless the folder has another version of the pack, so the team folder is the one source of learned fixes. The local copy only keeps them working while the folder is not synchronized. `lessonGuide.ts` describes the format. `readLessons` turns each one into a source rule pack with an id that starts with `learned/`, and the normal parser checks it.

- `testExample` runs a rule on its `before` code. The result must be exactly `after`, and the rule must not match `after`. The check program reports failures, so Claude can correct them. This tests the edit, and not whether the program still works.
- The check does not print `DONE` until every finished task with a known place has a lesson or a reason to skip it.
- The action `helper` uses a function that is added to the file, so that a fix of several lines can also be automatic. `parseHelper` accepts one plain function that loads only modules of Node.js, and none that start processes or run text as code. The function is an `addition` of the change: several changes can need it, and it is inserted once. Files with `import` get imports instead of `require`. TypeScript files are left out, because the function has no types.
- The risk of the rule is always high, whatever the file says. See Confidence for when a proven fix counts as medium.
- A fix that no action can express is kept as text in `solutions` and appears in later task lists.
- A learned change takes the place of a bundled rule without a change, if it stands for at least the same migration rules.
- `LessonKeeper` saves by itself in a workspace from which the developer handed work over, after agreeing to it. A `learned.json` that came with a project waits for a review. It never waits for a message without a modal dialog, because such a message can stay open for ever. The packs are in the storage of imported packs, outside every project. Each lesson is a separate pack, so one that no longer fits after an update does not affect the others.

### Package manager work

CIMP never installs packages. For findings that only npm can resolve, `cimp.preparePackageTask` types one of two fixed commands, `npm install` or `npm rebuild`, into a terminal without starting it.

### Intermediate releases

`ReleaseCatalog.linesBetween(source, target)` returns every known release line after the source, up to and including the target, in order.

A rule names the exact releases in which a change first appeared (`effectiveIn`), one per release line if it was backported, and the releases in which it was taken back (`until`). A release contains the change if its own line lists it and the release is not older, or if its line is newer than every listed line. A rule applies to a migration when the target contains the change and the source does not.

A direct plan compares source and target once. A sequential plan does the same between its stops: the latest release of each LTS line in between, then the target. An imprecise source means its earliest release and an imprecise target its latest, and the plan states this.

### Finding status

| Status | Meaning |
| --- | --- |
| `affected` | Project files or source code contain evidence |
| `not-found` | Project files or source code were checked and contain none |
| `review` | Only a person can decide, or the evidence is incomplete |
| `not-checked` | No source rule covers it, or not every source file could be analyzed |

Each rule pack declares which release lines it covers. The planner turns missing coverage into stated gaps, so absent knowledge never looks like a clean result.

### Configuration changes

`locateVersions` finds the characters that state a version. It replaces a candidate with a version that nothing declares and parses the file again. The candidate counts only if exactly the intended declarations changed. The detection parsers therefore also prove the edits, and no second description of each file format is needed. One place can decide several declarations, such as a Dockerfile `ARG`. It is changed only if all of them should get the same version.

### Execution and rollback

`MigrationExecutor` applies changes in this order:

1. Read every file, compare it with the hash that was reviewed, compute the new content in memory, and parse it. Any problem stops here, before the first write.
2. Save the original bytes and a run record with the status `applying`.
3. Replace each file through a temporary file and a rename. The content is compared again just before the rename.
4. Set the status to `applied`. If a write fails, put back what was written and set `failed`.

A record holds the hash of each file before and after. The state of a file always follows from its current content: it is the original, the migrated version, or someone else's edit. This needs no journal that could be wrong after a crash. A run that is still `applying` when an analysis finds it was interrupted, and blocks new runs until it is restored or kept.

A rollback writes only where the current content is exactly what CIMP wrote. Everything else is a conflict, which is reported and left alone.

After a run that changes version declarations, the session keeps the old source version (`origin: "migration"`). Otherwise the source would equal the target, and the remaining work would disappear from the plan.

### Validation

`ProjectValidator` builds a list of checks, and the developer selects those that run project code. Tools are started directly with a Node.js executable and a file from the workspace's `node_modules`, without a shell. npm comes from the same installation as the runtime. Build and test scripts run only on the target version. Type check and lint may use another runtime, and the result says so. Anything that could not run is `not-available`, and a tool that breaks is `failed`.

`checkBefore` runs only the tools and scripts of the project, before the first change for a target. It uses the source runtime if it is installed. The result is stored in the run records, so it survives a reload. `compareWithBaseline` compares each check by its id, and problems by code and file without the line, because edits move code. If a list of problems is missing or was cut off, the result says that the reasons may differ.

### Imported rule packs

`KnowledgeBase` combines the bundled packs with imported ones. An import checks the complete new set first: the format, references between rules, conflicts with bundled ids, and fix templates. Only then does it store normalized copies in VS Code's storage folder. A stored pack that no longer loads, for example after an update of CIMP, is skipped with a warning.

JavaScript and TypeScript packs are parsed, and `readRuleModule` computes the value of the exported literal. Functions, calls and imported values are refused. No code from a pack is ever run.

New rules need a new planner and analyzer. `MigrationSession.changeRules` takes both, drops the old result, and keeps the selections and decisions for the next analysis.

### Dashboard

The extension renders the page from the same `MigrationSessionState` as the sidebar. `dashboardView.ts` is a pure function from state to HTML sections, and the `html` template escapes every inserted value. `DashboardPanel` sends only the sections that changed. The script in the page puts them in place, keeps focus, open sections and typed text, and reports clicks.

The content security policy allows the bundled script and style sheet, and nothing else. A message from the page can only select an entry from a fixed table of commands. These check their arguments and ask for confirmation like everywhere else, so the page cannot approve or apply anything on its own.

Each rule counts once in the chart, at the first release line on the path that has the change.

## 5. Migration Workflow

```mermaid
sequenceDiagram
    actor User
    participant UI as VS Code UI
    participant Core as Migration Engine
    participant Rules as Local Rules
    participant AST as AST Engine
    participant Files as Workspace Files
    participant Tools as Local Validators

    User->>UI: Open project
    UI->>Core: Analyze workspace
    Core->>Files: Read project configuration
    Core-->>UI: Detected technologies and conflicts

    User->>UI: Select source and target versions
    UI->>Core: Create migration plan
    Core->>Rules: Match local migration rules
    Rules-->>Core: Applicable rules and risks
    Core-->>UI: Migration plan

    UI->>Core: Generate previews
    Core->>AST: Find and transform affected syntax
    AST-->>Core: Original and proposed text
    Core-->>UI: Transformation previews

    User->>UI: Approve or reject changes
    UI->>Core: Apply approved changes
    Core->>Files: Create snapshot
    Core->>Files: Apply approved edits

    Core->>Tools: Run local validation
    Tools-->>Core: Pass, fail, warning, or manual results
    Core-->>UI: Final migration report
```

## 6. State and Safety Model

```mermaid
stateDiagram-v2
    [*] --> Discovered
    Discovered --> Analyzed: Versions detected
    Analyzed --> Planned: Target selected
    Planned --> Previewing: Generate transformations
    Previewing --> Approved: User approves changes
    Previewing --> Planned: User rejects changes
    Approved --> Applying: Create snapshot
    Applying --> Validating: Approved edits applied
    Validating --> Completed: Validation finished
    Validating --> Failed: Validation or execution error
    Completed --> RolledBack: User requests rollback
    Failed --> RolledBack: Safe rollback available
    RolledBack --> [*]
    Completed --> [*]
```

Before modifications:

1. Confirm the workspace boundary.
2. Detect conflicting external file changes.
3. Create a snapshot.
4. Record each proposed transformation.
5. Require approval for every change and explicit approval for high-risk rules.

## 7. Offline and Security Boundaries

```mermaid
flowchart LR
    EXT["CIMP Extension"] -->|Read only| WS["Workspace"]
    EXT -->|Read| BR["Bundled Rules"]
    EXT -->|Optional local import| IR["User-Selected Local Rule Pack"]
    EXT -->|Process only| TL["Existing Local Tools"]

    WS -. prohibited .-> NET["Internet"]
    TL -. prohibited .-> NET
    EXT -. prohibited .-> NET
    EXT -. prohibited .-> ENV["Environment Secrets"]
```

The extension must not read `.env` values, make HTTP requests, execute remote code, send telemetry, download packages, or install dependencies.

## 8. Folder Structure (implemented)

```text
src/
  extension.ts               composition root
  commands/                  VS Code command handlers
  providers/                 dashboard/, sidebar, report, change preview, version picker, log adapter
  core/
    contracts.ts             ports
    migration-orchestrator/  MigrationSession
    migration-planner/       plans, validation requirements, comparison
    project-discovery/       scanner, tools, flags
    version-management/      version parsing, detection, catalog, targets, runtime probe
    reporting/               Markdown reports
    migration-executor/      applying and rolling back changes
    workspace/               read and write guards, encodings, secret-file rules
  codemod/                   parser/, transformer/, generator/ and SourceCodeAnalyzer
  configuration/             parsers: runtime-config/, docker/, ci-cd/; proposed changes
  dependency/                lockfile-analyzer/, compatibility/
  rules/                     loader/, registry/, matcher/, imported/
  rollback/                  snapshots and run records
  validation/                checks, local tools, process runner
  models/                    shared data types
  utils/
migration-rules/node/
  releases/                  release catalog (generated)
  deprecated-apis/           rule pack (generated)
  removed-apis/              rule pack (generated)
  runtime-config/            removed flags (generated)
  compatibility/             native ABI (generated), runtime behavior (maintained by hand)
  source-rules/              API use in code, its fixes and known solutions (maintained by hand)
scripts/                     bundling, data generation, VS Code smoke test
resources/dashboard/         script and style sheet of the dashboard page
test/                        unit/, integration/, vscode/, fixtures/
```

`commands/`, `providers/` and `extension.ts` may import `vscode`; nothing else may. `test/unit/architecture.test.cjs` enforces this, the absence of circular imports, which modules may start processes or write files, and that only `codemod/` uses the TypeScript compiler. The compiler is loaded on the first analysis, not at activation.

## 9. Implementation Plan

| Phase | Content | State |
| --- | --- | --- |
| 1. Foundation | Activation, sidebar, discovery, source version detection, target selection, tests | Implemented |
| 2. Version intelligence and planning | Breaking-change knowledge, rule registry, direct and sequential plans, comparison | Implemented |
| 3. AST codemods | Parser, transformations, preview and approval, first automated rules | Implemented |
| 4. Execution, validation, rollback | Snapshots, applying approved changes, configuration migration, local validation | Implemented |
| 5. Dashboard and expansion | Webview, history, more rule packs, local rule import, end-to-end fixtures, performance | Implemented |

Each phase must compile and pass its tests before the next one begins.
