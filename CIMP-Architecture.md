<div align="center">

# 🧠 CIMP Architecture

### Continuous Intelligence & Modernization Platform

**Node.js runtime modernization, fully offline**

![Version](https://img.shields.io/badge/version-0.19.0-blue?style=for-the-badge)
![Phase](https://img.shields.io/badge/phase-6.3-purple?style=for-the-badge)
![Node.js](https://img.shields.io/badge/Node.js-4_→_26-339933?style=for-the-badge&logo=node.js&logoColor=white)
![Offline](https://img.shields.io/badge/network-none-critical?style=for-the-badge)
![VS Code](https://img.shields.io/badge/VS_Code-1.90+-007ACC?style=for-the-badge&logo=visualstudiocode&logoColor=white)

[README](README.md) · [Getting Started](GETTING-STARTED.md) · [Rule Packs](RULE-PACKS.md) · [Executive Brief](CIMP-Executive-Brief.md)

</div>

---

| 📄 Document type | 👥 Audience | 🚦 Status |
| :--- | :--- | :--- |
| Solution architecture (as built) | Enterprise and solution architects, security reviewers, engineering leads | Phases 1 to 6 implemented. Sections marked *target* describe the intended direction |

<details>
<summary><b>📑 Table of Contents</b></summary>

1. [🎯 Executive Summary](#1--executive-summary)
2. [🧭 Architecture Drivers](#2--architecture-drivers)
3. [🌐 System Context](#3--system-context)
4. [🏗️ Logical Architecture](#4-️-logical-architecture)
5. [🔄 End-to-End Migration Flow](#5--end-to-end-migration-flow)
6. [🔍 Analysis and Planning](#6--analysis-and-planning)
7. [🛠️ Source Analysis and Code Transformation](#7-️-source-analysis-and-code-transformation)
8. [⚖️ Change Governance](#8-️-change-governance)
9. [💾 Execution, Recovery and Rollback](#9--execution-recovery-and-rollback)
10. [✅ Validation](#10--validation)
11. [🤖 AI-Assisted Handover and the Learning Loop](#11--ai-assisted-handover-and-the-learning-loop)
12. [📚 Knowledge Management and Team Sync](#12--knowledge-management-and-team-sync)
13. [🖥️ Presentation Layer](#13-️-presentation-layer)
14. [🔐 Security Architecture](#14--security-architecture)
15. [📦 Deployment View](#15--deployment-view)
16. [🗂️ Codebase Structure](#16-️-codebase-structure)
17. [🧪 Quality Assurance and Fitness Functions](#17--quality-assurance-and-fitness-functions)
18. [📌 Key Architecture Decisions](#18--key-architecture-decisions)
19. [⚠️ Risks and Known Limits](#19-️-risks-and-known-limits)
20. [🗺️ Roadmap](#20-️-roadmap)
21. [📖 Glossary](#21--glossary)

</details>

---

## 1. 🎯 Executive Summary

CIMP is a **VS Code extension** that moves a Node.js application from one Node.js runtime version to any other (**Node.js 4 → 26**). It runs **fully offline**. It:

> 🔎 **detects** the real source version → 🗺️ **plans** the migration → ✏️ **changes** code and configuration through reviewed edits → ✅ **validates** with the project's own tools → ⏪ can **roll everything back**.

> [!IMPORTANT]
> **The central idea is a closed learning loop.** Work that CIMP cannot do safely is handed to Claude Code as a task list with an offline check program. Each fix that Claude finds once is tested, stored as a data-only rule pack, and shared through a team folder. **From then on every project gets it as an automatic, offline fix.**

### 📊 At a glance

| | Key figure | Value |
| :---: | :--- | :--- |
| 📜 | Bundled migration rules | **496** (deprecations, removals, behavior changes, removed flags, native ABI) |
| 🌳 | Source rules (AST-precise detection) | **166**, of which **75** have automatic fixes (98 fix patterns), **133** known solutions |
| 🧪 | Fix evidence | Every fix proven by examples and **140** generated context checks |
| 🟢 | Runtime range | **Node.js 4 to 26**, every release line in between |
| 🧩 | Code base | ~**19,000** lines of TypeScript in **139** modules, **41** commands |
| 📵 | Network access | **None.** No telemetry, no downloads, no installs |

> [!NOTE]
> **Out of scope:** framework migrations (React, Next.js, Express), CommonJS → ES module conversion, and package installation.

---

## 2. 🧭 Architecture Drivers

### 2.1 Business goals

| 🎯 Goal | 🏛️ Architectural response |
| :--- | :--- |
| Keep every service on a supported Node.js LTS | Any-to-any planning, direct and sequential strategies, complete release catalog |
| Reduce the cost of each upgrade | Automatic code and configuration changes; AI used only for what rules cannot do |
| Make knowledge permanent and shared | Learned fixes become tested rule packs in a team folder: the team's come in by themselves, yours go out when you share |
| Trust automatic changes | No fix without evidence: examples, unchanged code and generated context checks ([8.3](#83-fix-evidence)) |
| Give fast feedback after a change | Only the tests that load changed files run ([10.1](#101-tests-of-changed-files)) |
| Usable on sensitive and air-gapped code | No network, secrets never read, rule packs are data and never executed |

### 2.2 Quality attributes

| Attribute | Scenario | Mechanism |
| :--- | :--- | :--- |
| 🛡️ **Security** | A rule pack, project file or dashboard message tries to run code | Packs are parsed as literals only; the webview can only select commands from a fixed table; no shell |
| 🤫 **Confidentiality** | A project contains `.env`, keys or credential folders | `WorkspaceFiles` refuses them by name; reports and task lists quote no source code |
| 🔗 **Integrity** | A file changes between review and apply | Every change carries the hash of the file it was made for; the executor refuses on mismatch |
| ♻️ **Recoverability** | VS Code crashes during apply | Run record with status `applying`; file state is derived from content hashes, not a journal |
| ✔️ **Correctness** | An edit produces invalid code | The combined result is parsed again; on failure every proposal for that file becomes a manual task |
| 🎯 **Precision** | An imported or learned fix also matches a same-named local function | `checkEvidence` runs the fix on context variants and refuses the pack |
| 🙋 **Honesty** | A breaking change has no source rule | Reported as `not-checked` or a stated coverage gap, never as a clean result |
| ⚡ **Performance** | The developer changes the target version | Analysis is version-independent and cached; only the planner, a pure function, runs again |
| 🚚 **Portability** | The engine must run as a CLI or in CI | The core imports no VS Code API; enforced by an architecture test |
| 🧱 **Extensibility** | A team adds rules for its own libraries | Rules are declarative JSON/JS/TS data; a new rule needs no engine change |

### 2.3 Constraints

> [!CAUTION]
> - 📵 **Offline only:** no HTTP requests, telemetry, remote code, package downloads or installs.
> - 🧩 Runs in the VS Code extension host (`extensionKind: workspace`, VS Code 1.90+). Not active in untrusted or virtual workspaces.
> - 🚫 Project code is **never run during analysis**. Project tools run only during validation, after the developer selects them.
> - ✍️ Nothing is written into the project except approved changes (and ESLint auto-fixes made by the handover check on files the assistant changed).

---

## 3. 🌐 System Context

```mermaid
flowchart LR
    DEV(["👤 Developer"])
    subgraph Machine["💻 Developer machine (offline)"]
        CIMP["🧠 CIMP<br/>VS Code extension"]
        WS[("📁 Project workspace")]
        TOOLS["🔧 Project tools<br/>tsc, ESLint, npm scripts"]
        RT["🟢 Installed Node.js runtimes"]
        CC["🤖 Claude Code<br/>(optional)"]
    end
    TEAM[("☁️ Team folder<br/>OneDrive / SharePoint / network share")]

    DEV -->|reviews, approves, rolls back| CIMP
    CIMP -->|reads; writes approved changes| WS
    CIMP -->|starts directly, no shell| TOOLS
    CIMP -->|probes versions| RT
    CIMP -->|writes task list, opens prompt| CC
    CC -->|edits code; writes learned fixes| WS
    TEAM -->|rule packs come in by themselves| CIMP
    CIMP -->|Share with team| TEAM

    classDef core fill:#4f46e5,stroke:#312e81,color:#fff
    classDef ai fill:#d97706,stroke:#78350f,color:#fff
    classDef store fill:#0f766e,stroke:#134e4a,color:#fff
    class CIMP core
    class CC ai
    class WS,TEAM store
```

> [!TIP]
> CIMP itself **never talks to a network**. The team folder is a local path; any synchronization is done by the organization's own sync client. Claude Code is optional and is started only by the developer, who sends the prompt.

---

## 4. 🏗️ Logical Architecture

### 4.1 Layers

```mermaid
flowchart TB
    subgraph L1["🖥️ Presentation (may import vscode)"]
        CMD["Commands (41)"]
        SB["Sidebar tree"]
        DB["Dashboard webview"]
        ED["Editor assistant<br/>diagnostics, Quick Fix, fix-on-save"]
        PV["Diff preview, reports"]
    end

    subgraph L2["⚙️ Application"]
        MS["MigrationSession<br/>immutable state, decisions, cache"]
    end

    subgraph L3["🧠 Domain core (no vscode)"]
        DISC["Project discovery"]
        VER["Version detection and release catalog"]
        PLAN["Migration planner"]
        SRC["Source analysis and codemods"]
        CONF["Configuration changes"]
        DEP["Dependency analysis"]
        CNF["Confidence and experience"]
        EXE["Executor and rollback"]
        VAL["Validation and baseline"]
        HO["Claude handover and check"]
    end

    subgraph L4["📚 Knowledge"]
        RR["RuleRegistry"]
        KB["KnowledgeBase<br/>bundled + imported + learned"]
        TF["Team folder sync"]
    end

    subgraph L5["🛡️ Infrastructure guards"]
        WF["WorkspaceFiles (read guard)"]
        WW["WorkspaceWriter (write guard)"]
        RS["RunStore (snapshots outside the project)"]
        PR["Process runner (no shell)"]
    end

    L1 --> L2 --> L3
    L3 --> L4
    L3 --> L5

    style L1 fill:#eef2ff,stroke:#4f46e5
    style L2 fill:#f5f3ff,stroke:#7c3aed
    style L3 fill:#ecfdf5,stroke:#059669
    style L4 fill:#fffbeb,stroke:#d97706
    style L5 fill:#fef2f2,stroke:#dc2626
```

| Layer | Rule |
| :--- | :--- |
| 🖥️ **Presentation** | Only `commands/`, `providers/` and `extension.ts` may import `vscode`. They hold no migration logic |
| ⚙️ **Application** | `MigrationSession` is the only dependency of every user interface. It owns state, decisions and caching |
| 🧠 **Domain core** | Pure where possible (planner, configuration parsers, dashboard view). Depends on ports in `src/core/contracts.ts` |
| 📚 **Knowledge** | Rules are data. Loading validates ids, references, cycles and conflicts before anything is used |
| 🛡️ **Infrastructure** | The only modules allowed to read, write or start processes, each with its own guard |

### 4.2 Module responsibilities

| Module | Responsibility | Key types |
| :--- | :--- | :--- |
| Project discovery | Read structure, packages, tools and flags without modifying anything | `ProjectDiscoverer` |
| Version detection | Compare declarations as semver ranges, report evidence and conflicts | `SourceVersionDetector`, configuration parsers |
| Release catalog | Annotate versions with release facts; list lines between source and target | `ReleaseCatalog` |
| Planner | Pure function from analysis and version pair to direct and sequential plans | `MigrationPlanner` |
| Rule registry | Load, validate, order and de-duplicate rules; report conflicts | `RuleRegistry` |
| Source analysis | Parse, resolve Node.js APIs across files, match rules, propose edits | `SourceCodeAnalyzer`, `NodeApiResolver`, `ModuleGraph` |
| Configuration changes | Locate and rewrite version declarations, proven by re-parsing | `locateVersions` |
| Dependency analysis | Lockfiles (npm v1 to v3, pnpm), `engines`, native ABI | `dependency/` |
| Confidence | Final risk and confidence per change from match kind, test coverage and history | `assessChange`, `readExperience` |
| Executor and rollback | All-or-nothing apply, crash recovery, conflict-safe rollback | `MigrationExecutor`, `RunStore` |
| Validation | Syntax, remaining APIs, dependencies, types, lint, build and tests; baseline comparison | `ProjectValidator`, `compareWithBaseline` |
| Editor assistant | Live hints and Quick Fixes in open editors | `MigrationAssistant`, `createHints` |
| Path scan | Limit the state to one file or folder | `scanPath`, `toScanPath` |
| Handover | Task lists, check program, answers, learned fixes | `createTaskList`, `check.ts`, `readAnswers`, `LessonKeeper` |
| Team knowledge | Three-way sync of rule packs with the team folder | `TeamFolder`, `planSync`, `syncWithTeam`, `TeamRules` |

### 4.3 Core interfaces

```mermaid
flowchart LR
    UI["🖥️ Dashboard, sidebar, commands, editor, reports"] --> MS["⚙️ MigrationSession"]
    MS --> PD["ProjectDiscoverer"]
    MS --> VD["SourceVersionDetector"]
    MS --> RP["LocalRuntimeProbe"]
    MS --> TA["TargetAssessor"]
    PD --> WF["🛡️ WorkspaceFiles (read guard)"]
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
    KB["📚 KnowledgeBase"] --> RR
    KB --> IP["Imported and learned packs"]
    TR["TeamRules"] --> KB
    TR --> TFD["TeamFolder"]
    MS --> SA["SourceAnalyzer"]
    SA --> WF
    SA --> RR
    MS --> AC["assessChange"]
    MS --> EX["MigrationExecutor"]
    EX --> WW["🛡️ WorkspaceWriter (write guard)"]
    EX --> ST["RunStore (snapshots outside the project)"]
    MS --> PV["ProjectValidation"]
    PV --> PR["Process runner"]
    MS --> HO["🤖 Handover (task lists, answers)"]

    classDef hub fill:#7c3aed,stroke:#4c1d95,color:#fff
    classDef guard fill:#dc2626,stroke:#7f1d1d,color:#fff
    class MS hub
    class WF,WW guard
```

| Component | Contract |
| :--- | :--- |
| **`MigrationSession`** | Publishes immutable state. Caches the analysis, so changing versions, strategy or scope **never rescans** the project |
| **`WorkspaceFiles`** | The only way the core reads file content. Enforces the workspace boundary, secret-file exclusion and size limits |
| **Configuration parsers** | Pure functions from text to version declarations. They know file formats, not version rules |
| **`SourceVersionDetector`** | Compares declarations as semver ranges. Two that cannot both be true are a conflict, and then **no version is chosen**. Hints (`@types/node`, the local runtime) never decide |
| **`ReleaseCatalog`** | Annotates versions with release facts. Does not limit which source and target can be combined |
| **`MigrationPlanner`** | Pure function from an analysis and a version pair to both plans and their comparison |
| **`RuleRegistry`** | Rejects duplicate ids, unknown references and circular requirements on load. Returns applicable rules in order, without superseded ones, and reports conflicts |
| **Project detectors** | Decide whether a rule affects the project, one detector per detection kind. Rules choose a kind, so a new rule needs no code |

---

## 5. 🔄 End-to-End Migration Flow

```mermaid
sequenceDiagram
    autonumber
    actor Dev as 👤 Developer
    participant UI as 🖥️ VS Code UI
    participant S as ⚙️ MigrationSession
    participant A as 🔍 Analysis
    participant P as 🗺️ Planner
    participant X as 💾 Executor
    participant V as ✅ Validation
    participant C as 🤖 Claude Code

    rect rgb(238, 242, 255)
    Note over Dev,A: Analyze
    Dev->>UI: Open project / dashboard
    UI->>S: analyze()
    S->>A: discover, detect versions, analyze source once
    A-->>S: evidence, conflicts, usages, code changes
    end

    rect rgb(245, 243, 255)
    Note over Dev,P: Plan
    Dev->>UI: Select target and strategy
    S->>P: plan(analysis, source, target)
    P-->>S: direct + sequential plans, findings, stages
    Dev->>UI: Check before migration
    S->>V: baseline with source runtime
    end

    rect rgb(236, 253, 245)
    Note over Dev,X: Apply
    Dev->>UI: Review, approve (high risk by id) or Auto-fix
    S->>X: apply approved changes
    X->>X: verify hashes, snapshot, atomic writes
    end

    rect rgb(255, 251, 235)
    Note over Dev,V: Validate
    Dev->>UI: Validate project
    S->>V: checks on target runtime, compare with baseline
    V-->>S: new vs. as-before problems, outcomes per change
    end

    rect rgb(254, 243, 199)
    Note over Dev,C: Hand over & learn
    Dev->>UI: Fix open issues with Claude
    S->>C: task list + check program in team folder
    C-->>S: edits, ticked tasks, learned fixes
    S->>S: next analysis reads answers, saves and shares lessons
    end
```

### 5.1 Session state model

```mermaid
stateDiagram-v2
    [*] --> Discovered
    Discovered --> Analyzed: versions detected (or conflict reported)
    Analyzed --> Planned: target selected
    Planned --> Reviewing: changes proposed
    Reviewing --> Applying: approved changes applied
    Applying --> Applied: all files written
    Applying --> Failed: write failed, files restored
    Applying --> Interrupted: crash found by next analysis
    Interrupted --> Applied: kept by developer
    Interrupted --> RolledBack: restored
    Applied --> Validated: validation finished
    Validated --> HandedOver: open tasks to Claude
    HandedOver --> Analyzed: next analysis reads answers
    Applied --> RolledBack: rollback (all or per file)
    Validated --> RolledBack
    RolledBack --> Analyzed

    classDef bad fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    classDef good fill:#dcfce7,stroke:#16a34a,color:#14532d
    class Failed,Interrupted bad
    class Applied,Validated good
```

**Run record statuses:** `open` (assistant working) · `applying` · `applied` · `failed` · `rolled-back`

---

## 6. 🔍 Analysis and Planning

### 6.1 Version detection

All version sources are read:

| Category | Sources |
| :--- | :--- |
| 📦 Package | `package.json` (`engines`, `devEngines`, `volta`) |
| 🔧 Version managers | `.nvmrc`, `.node-version`, `.tool-versions` |
| 🐳 Containers | Dockerfile and Compose |
| 🚀 CI/CD | GitHub Actions, GitLab, Azure Pipelines, CircleCI, Bitbucket, Travis |
| ☁️ Deployment | Serverless, AWS SAM, App Engine |

> [!IMPORTANT]
> Conflicting declarations are shown with evidence and **the developer decides; CIMP does not guess.**

In a workspace with several packages, the **root decides** the source version. Only if it declares none do the packages decide, and they can conflict. Packages in folders for tests, fixtures, examples and templates are excluded.

### 6.2 Intermediate releases

`ReleaseCatalog.linesBetween(source, target)` returns every known release line after the source, up to and including the target.

A rule names the exact releases in which a change first appeared (`effectiveIn`, one per release line if backported) and in which it was taken back (`until`). A rule applies when **the target contains the change and the source does not**.

| Strategy | Behavior |
| :--- | :--- |
| ➡️ **Direct** | Compares source and target once |
| 🪜 **Sequential** | Stops at the latest release of each LTS line in between where something needs fixing, then the target. The dashboard shows one step at a time and asks to continue when it is fixed |

> [!NOTE]
> An imprecise source means its **earliest** release and an imprecise target its **latest**, and the plan states this.

### 6.3 Finding status

| Status | Meaning |
| :--- | :--- |
| 🔴 `affected` | Project files or source code contain evidence |
| 🟢 `not-found` | Project files or source code were checked and contain none |
| 🟡 `review` | Only a person can decide, or the evidence is incomplete |
| ⚪ `not-checked` | No source rule covers it, or not every source file could be analyzed |

Each rule pack declares which release lines it covers. Missing coverage becomes a stated gap, so **absent knowledge never looks like a clean result**.

---

## 7. 🛠️ Source Analysis and Code Transformation

### 7.1 Pipeline

`SourceCodeAnalyzer` runs once per analysis for every source rule. Its result does not depend on the selected versions.

```mermaid
flowchart LR
    F["1️⃣ Filter<br/>skip files without rule keywords"] --> P["2️⃣ Parse<br/>TypeScript compiler, in memory"]
    P --> R["3️⃣ Resolve<br/>NodeApiResolver: aliases,<br/>destructuring, CJS + ESM"]
    R --> M["4️⃣ Match and fix<br/>declarative rule + fix action"]
    M --> V["5️⃣ Verify<br/>re-parse combined result"]
    V -->|valid| CH["✅ CodeChange"]
    V -->|invalid| MT["📝 Manual task"]

    classDef ok fill:#16a34a,stroke:#14532d,color:#fff
    classDef manual fill:#d97706,stroke:#78350f,color:#fff
    class CH ok
    class MT manual
```

| Step | What happens |
| :--- | :--- |
| 1️⃣ **Filter** | A file that contains none of the words the rules look for is not parsed. Results are cached for files whose content did not change |
| 2️⃣ **Parse** | The TypeScript compiler parses and binds names, without type libraries or other files. Loaded on the first analysis, not at activation |
| 3️⃣ **Resolve** | `NodeApiResolver` follows a name to its built-in module across shadowing, aliases, destructuring and both module systems. It gives up on anything reassigned or computed |
| 4️⃣ **Match and fix** | A rule names an API, optional call conditions and one of a fixed set of fix actions. **Rules contain no code.** A fix that cannot be proven safe returns a reason, which becomes a manual task |
| 5️⃣ **Verify** | Edits replace only the changed text. The combined result is parsed again; if invalid, every proposal for that file becomes a manual task |

### 7.2 Edit generation

- ✂️ **Minimal edits.** Only the affected expression changes; formatting and comments stay.
- 🧹 **Import tidying** <kbd>new in 5.13</kbd> When a change replaces the last use of a built-in module object (`import util from "node:util"`, `import * as util`, `const util = require("util")`), the import is removed too, so linters do not report an unused binding. Such a removal is marked `onlyWhole`: it happens only when every use is gone, and never when another change edits the same import. Imports of project files are never removed, because loading them can have side effects.
- 📏 **Blank-line tidying.** Removing whole lines between two blank lines also removes one blank line, so no double gaps remain.
- 🧰 **Helpers.** The fix action `helper` inserts one plain function (Node.js modules only, no process start or `eval`-like code) once per file, as an `import` or `require` matching the file. Not used in TypeScript files.
- 🧩 **Any subset is valid.** `combineChanges` resolves any selection of a file's changes into ordered, non-overlapping edits.

### 7.3 APIs that pass through several files

`readExports` lists what a file only passes on (`exports.isArray = util.isArray`, `module.exports = require("util")`, `export * from "util"`). `ModuleGraph` connects relative imports and follows a name through any number of files.

- If a file names the API to export it, **that file is changed**, and the usage lists where it is used (`usedIn`).
- Such a change lists the files it relies on with their hashes; the executor refuses it if one differs.
- The same graph tells which files a test file loads, used by the confidence model.

### 7.4 Configuration changes

`locateVersions` finds the characters that state a version by **replacing a candidate with an undeclared version and parsing the file again**. The candidate counts only if exactly the intended declarations changed.

> [!TIP]
> Detection parsers therefore also **prove** the edits, with no second description of each file format. A shared place such as a Dockerfile `ARG` is changed only if all its declarations should get the same version.

Configuration changes have the same `CodeChange` form as source changes, so review, preview and execution treat both alike.

### 7.5 Dependencies

Lockfiles npm v1 to v3 and pnpm are read. An npm 5 or 6 lockfile holds only names and versions; installed manifests in `node_modules` supply the rest, and the inventory is complete only if every required package is installed in the locked version.

> [!WARNING]
> CIMP **never installs packages**: `cimp.preparePackageTask` types `npm install` or `npm rebuild` into a terminal **without starting it**.

---

## 8. ⚖️ Change Governance

### 8.1 Review and approval

A `CodeChange` holds text edits, the hash of the file it was made for, risk, confidence and the releases that introduced the replacement. The planner offers it in the first stage whose release has the replacement.

| Control | Enforcement |
| :--- | :--- |
| ⏳ Every change starts as pending | `MigrationSession` |
| 🔴 High-risk changes need approval by id | Enforced **in the core**, not only in the UI |
| 🔗 Decisions never carry over to edited code | The change id contains the file hash |
| 👁️ Preview refuses stale content | Preview reads the file again and compares the hash |
| ⚡ Auto-fix | One modal dialog lists all files and names each high-risk change (up to 15) |
| 💾 Fix-on-save (`source.fixAll.cimp`) | Excludes high-risk changes |

### 8.2 Confidence model

`assessChange` decides how far a change can be trusted **in this project**: how it was matched, whether a test file loads the file, and how the same fix did before. Everything that depends on risk follows from its result.

`recordOutcomes` adds validation results to each applied change:

| Outcome | Condition |
| :--- | :--- |
| ✅ `verified` | Passing tests on the target runtime that load the file, **and** a file with exactly the content CIMP wrote |
| ❌ `failed` | Types, build or tests fail that did not fail before. All unverified changes of the run become suspects; a later validation clears the innocent ones |

`readExperience` counts outcomes across all workspaces by `fixKey`, which includes a hash of the rule, so experience never carries over to another fix. It is read from the run records; there is no second store.

> [!NOTE]
> Only **learned** fixes can lose their high risk (for example after three passing migrations with test coverage and no failure), because for bundled and imported rules a person chose the risk.

---

### 8.3 Fix evidence

Three principles hold for every rule, built in or imported:

1. 📜 **A rule says what changed, why and when**: `title`, `description`, `effectiveIn` and `references` are required. A source rule reaches them through `appliesTo`, and a fix adds `availableSince`.
2. 🌳 **A fix understands the code, not the text**: matches resolve names through the parser (AD-3). Text-only matches (`property`, `string`) are always *possible* and their fixes high risk.
3. 🧪 **Every automatic fix has evidence**: `checkEvidence` (`codemod/fixEvidence.ts`) is the one gate for fixes from a file, the team folder or Claude.

| Check | Fails when |
| :--- | :--- |
| Examples | A fix does not turn `before` into exactly `after`, or changes `after` again |
| Pattern coverage | A fix pattern is used by no example (each pattern is tested by the rule up to it, against the rule before it) |
| Unchanged code | The fix changes code that the rule lists under `unchanged` |
| Context checks | The fix changes a variant that CIMP derives from each `before`: the module made a file of the project, a global (also `globalThis.x`, and globals that stand for a module such as `Buffer`) made a local variable, or the code put in a comment |

Imported packs are checked at import; a stored pack with a fix but no example is not loaded. Bundled fixes use their test fixtures as evidence (`input`/`expected` as the example, `negative` as unchanged), so the same gate runs over all of them in `test/unit/fixEvidence.test.cjs`. The import confirmation states the evidence that the fixes passed.

## 9. 💾 Execution, Recovery and Rollback

`MigrationExecutor` applies changes **all-or-nothing**:

```mermaid
flowchart LR
    A["1️⃣ Read & verify<br/>hash · compute · parse<br/><i>stop before first write</i>"] --> B["2️⃣ Snapshot<br/>original bytes + run record<br/>status <code>applying</code>"]
    B --> C["3️⃣ Atomic write<br/>temp file + rename<br/>re-compare before rename"]
    C -->|success| D["4️⃣ ✅ <code>applied</code>"]
    C -->|write fails| E["↩️ restore written files<br/>❌ <code>failed</code>"]

    classDef ok fill:#16a34a,stroke:#14532d,color:#fff
    classDef bad fill:#dc2626,stroke:#7f1d1d,color:#fff
    class D ok
    class E bad
```

1. Read every file, compare it with the reviewed hash, compute the new content in memory and parse it. Any problem stops here, before the first write.
2. Save the original bytes and a run record with status `applying` in `RunStore`, **outside the project**.
3. Replace each file through a temporary file and a rename, comparing the content again just before the rename.
4. Set status `applied`. If a write fails, restore what was written and set `failed`.

> [!IMPORTANT]
> The state of each file follows from **its content alone**: original, migrated, or someone else's edit. No journal can become wrong after a crash. A run still `applying` at the next analysis was interrupted and blocks new runs until it is restored or kept.

**⏪ Rollback** writes only where the current content is exactly what CIMP wrote. Anything else is a conflict, reported and left alone. Rollback works for the whole migration or single files.

After a run that changes version declarations, the session keeps the old source version (`origin: "migration"`), so the remaining work does not disappear from the plan.

---

## 10. ✅ Validation

`ProjectValidator` builds a list of checks, and the developer selects those that run project code.

| Check | Runtime |
| :--- | :--- |
| 🧾 Syntax, remaining APIs, dependencies | In-process, no project code |
| 🔤 Type check, lint | May use another runtime; the result says so |
| 🏗️ Build and test scripts | Target version only |

- 🚫🐚 Tools start directly with a Node.js executable and a file from the workspace's `node_modules`, **without a shell**. npm comes from the same installation as the runtime.
- 🧹 Lint runs `eslint .` in each package that has ESLint installed (`lintPackages`). Errors are recorded by file, line and rule, **without messages**, which can quote code.
- ⚪ Anything that could not run is `not-available`; a tool that breaks is `failed`.
- 📐 **Baseline.** `checkBefore` runs the project's tools before the first change for a target, on the source runtime if installed, and stores the result in the run records. `compareWithBaseline` compares checks by id and problems by code and file (not line, because edits move code), so a failure is marked **new** or **as before**.
- 💾 **Lint results persist** <kbd>new in 5.13</kbd> The session keeps the last lint results (`state.lint`) even after the code changes, because the Claude handover builds lint tasks from them.

### 10.1 Tests of changed files

<kbd>new in 0.18</kbd> `cimp.runChangedTests` runs only the tests that matter for the files that Auto-fix or Claude changed.

- 🔗 `relatedTests` (`validation/relatedTests.ts`) walks the project's import graph (`ProjectLinks.importedBy`) backwards from each changed file and collects test files, plus changed test files themselves. This follows what files load; it is **not a measured coverage**.
- 🏃 `findTestRunner` picks the runner that the package's `test` script names or has installed: **Jest, Vitest, Mocha** or the **Node.js test runner**. Installed runners start from their own package, without a shell; the Node.js runner runs each file alone, because its report does not name failed files.
- 🎯 Tests run on the **target runtime only**. At most `MAX_TEST_FILES` (100) run at once; the rest are named, so nothing looks passed that did not run.
- 🖥️ The dashboard section **Tests of changed files** lists changed files, their tests and the last result. **Test Changed Files** is offered right after Auto-fix and in **Review Claude's Changes**, and **Validate Project** offers it as an optional check (`CHANGED_TESTS`). The full validation report is not replaced.
- 🤖 Failed test files go to Claude as a **Failing tests** section of the task list (see [11.3](#113-the-check-program)).
- 🧯 Project tools never inherit `NODE_TEST_CONTEXT`, which would make the Node.js runner skip every test and report a pass.

---

## 11. 🤖 AI-Assisted Handover and the Learning Loop

### 11.1 Concept

```mermaid
flowchart LR
    A["🚧 CIMP cannot fix safely"] --> B["📋 Task list + check program<br/>in team folder"]
    B --> C["🤖 Claude Code fixes,<br/>runs check until DONE"]
    C --> D["📝 learned.json"]
    D --> E["🧪 checkEvidence:<br/>examples, unchanged,<br/>context checks"]
    E --> F["📦 Learned rule pack<br/>(high risk by default)"]
    F --> G["☁️ Team folder sync"]
    G --> H["⚡ Next project:<br/>automatic offline fix"]
    H -.-> A

    classDef ai fill:#d97706,stroke:#78350f,color:#fff
    classDef win fill:#16a34a,stroke:#14532d,color:#fff
    class C ai
    class H win
```

> [!TIP]
> 💡 **AI is paid for once per problem, not once per project.** CIMP makes no request itself: it writes the task list and opens Claude Code with a prompt that the developer sends.

### 11.2 Task lists

`cimp.fixWithClaude` hands over known places without an automatic change, every change without a check, and **lint errors** from the last validation. Warnings and notes come last with shorter texts.

- 📁 Task lists live in `handoverFolder(teamFolder, workspaceRoot)`, one folder per project in the team folder. Nothing is written into the project, and a handover requires a team folder.
- 📝 `createTaskList` writes one line per task, with places and **without source code**. Only the first stage of the plan is included.
- 🔢 **One list per version pair** <kbd>new in 5.13</kbd> Files are named `tasks-[<rule>-]<from>-to-<to>.md` or `path-<hash>.md`, so a list for other versions never overwrites the answers of this one.
- 🧹 **Lint tasks** <kbd>new in 5.13</kbd> One task per failed ESLint rule: only new problems if a baseline exists, otherwise all. The instruction is to fix the code, not the ESLint configuration, and to add no disable comments.
- 🎯 `scanPath` handovers name the path in the first line; their answers are not read for the whole project.
- 🧪 **Failing tests** <kbd>new in 0.18</kbd> Test files that failed in the last run of [tests of changed files](#101-tests-of-changed-files) become a task section of their own.
- ✅ **Reviewed entries are left out** <kbd>new in 0.17.9</kbd> Entries that a person closed (see [11.7](#117-review-decisions)) go to Claude neither in the bulk list nor one by one.

### 11.3 The check program

`check.cjs` starts `dist/check.js`, which runs **without VS Code and without network**:

| # | Step |
| :---: | :--- |
| 1 | Lets the project's own ESLint fix what it can, **only in source files changed since the list was made** <kbd>new in 5.13</kbd> |
| 2 | Analyzes the source again with the same rules, then lints as CIMP's Lint check does and prints up to 15 `LINT file:line rule` lines |
| 3 | Prints the next task, ticked tasks whose certain matches remain, and syntax errors in edited files |
| 4 | Before `DONE`, runs the failing tests and the tests that load every file Claude changed, on the target runtime, and prints one `TEST FAILED <file>` line per failure with the command that shows why <kbd>new in 0.18</kbd> |
| 5 | Prints **`DONE`** only when all of this is clear and every finished task with a known place has a lesson or a reason to skip it |
| 6 | **At `DONE`, writes `<list>.done.json`** <kbd>new in 5.13</kbd>, a content fingerprint of every source file. CIMP then tells real changes from files that a formatter or linter merely saved again |

> [!NOTE]
> On a Node.js version before 20, the check runs on VS Code's runtime.

### 11.4 Reading answers

`readAnswers` reads the ticked boxes of earlier lists during each analysis.

- 🗂️ Answers are kept per version pair, newest first. A list that covered a wider range answers a narrower stage (work done up to Node.js 25 also covers the stop at 16).
- 🚫 An answer does not count if the code still has a certain match.
- 🕒 A source file counts as changed after the answer if its content differs from the `DONE` snapshot, or, without a snapshot, if it is newer than the list. The next list names those files.
- 🧯 A broken snapshot in the shared folder is treated as absent.

### 11.5 Tracking assistant edits

`HandoverTracker` saves the known files before a handover as a run with status `open`. Each analysis compares them with the disk and lists **changed, deleted and new** files. The run becomes `applied` when the developer keeps the changes, when CIMP writes files itself, or after a day; from then on normal conflict rules protect later edits.

### 11.6 Learned fixes

Claude can write reusable fixes to `learned.json` next to the task list (format in `lessonGuide.ts`).

- 🏷️ `readLessons` turns each into a source rule pack with an id starting `learned/`, checked by the normal parser.
- 🧪 `checkEvidence` (`codemod/fixEvidence.ts`) runs the rule on its `before` code; the result must equal `after`, and the fix must not change `after`. Claude can add `unchanged` code that the fix must leave alone, and CIMP adds its own **context checks** (see [8.3](#83-fix-evidence)).
- 🔴 Learned rules are **always high risk at first**, whatever the file says (see [8.2](#82-confidence-model)).
- 📝 A fix that no action can express is kept as text in `solutions` and appears in later task lists.
- 🔁 A learned change replaces a bundled rule without a change if it covers at least the same migration rules.
- 🛂 `LessonKeeper` saves automatically in a workspace from which the developer handed work over. A `learned.json` that arrived with a project **waits for a review** in a modal dialog.
- 📦 Each lesson is a separate pack in the extension's storage, so one that no longer fits after an update does not affect the others.
- 🧾 Since 0.19 the example is stored on the rule (`examples`), and a lesson may list `unchanged` code. Packs from before keep a top-level `example`, which the parser still reads.

### 11.7 Review decisions

<kbd>new in 0.17.9</kbd> Entries marked **Needs your review** can be closed by a person (`cimp.markReviewed`).

- ✅ **Reviewed** on one entry closes it without a question; **Mark N as reviewed** closes all open review entries of the current stage after a confirmation that lists them.
- 📁 Decisions are written to `reviewed-<from>-to-<to>.md` in the project's folder of the team folder, next to Claude's task lists, so the whole team shares them. The file says that it is not a task list for an assistant.
- 🔁 Unlike Claude's answers, a review stays closed when the code changes. **Open again** removes it and brings Claude's earlier answer back.
- 🧭 In a plan with several stages, the work for Claude covers the current stage only. When nothing is left there, the dashboard says how many changes wait for a later stage and offers **Continue from the new version** or **Switch to the direct plan**.

---

## 12. 📚 Knowledge Management and Team Sync

### 12.1 Rule sources

| Source | Location | Trust |
| :--- | :--- | :--- |
| 📦 **Bundled** | `migration-rules/node/` in the extension | Generated from release data or maintained by hand, tested per rule |
| 📥 **Imported** | Extension storage (normalized copies) | Validated as a complete set before storing |
| 🧠 **Learned** | Extension storage, published to team folder | Tested on its example; high risk until proven |
| 👥 **Team** | Team folder, one pack per file | Checked pack by pack on read; learned fixes re-tested |

> [!CAUTION]
> JavaScript and TypeScript packs are parsed, and `readRuleModule` computes the exported literal. Functions, calls and imported values are refused. **No code from a pack is ever run.**

An import checks format, references, conflicts with bundled ids and fix templates for the complete new set first. `MigrationSession.changeRules` swaps in a new planner and analyzer, drops the old result and keeps selections and decisions.

### 12.2 Two-way sync

```mermaid
flowchart LR
    L["💻 Local packs"] --> PS["🔀 planSync<br/>three-way compare"]
    T["☁️ Team folder packs"] --> PS
    B["🕓 Last common version"] --> PS
    PS --> SY["🔄 syncWithTeam"]
    SY --> L
    SY --> T

    classDef sync fill:#0f766e,stroke:#134e4a,color:#fff
    class PS,SY sync
```

- 🔀 `planSync` compares the team folder with local packs and the last common version, so it can tell which side changed or removed a pack. If both changed, **the newer one wins**.
- ⏱️ `TeamRules` runs the sync at start, after an analysis, after a change on either side (folder watcher and `KnowledgeBase.onDidChange`) and every **5 minutes**, one run at a time.
- 🔒 While the session must not change rules, only the folder is updated.
- 🧯 An empty, missing or partly unreadable folder **never counts as removed rules**.
- 📤 `TeamRules.publish` writes learned fixes to the team folder without a question unless the folder has another version of the pack. The **team folder is the single source** of learned fixes; the local copy keeps them working while the folder is not synchronized.
- 🖥️ The setting `cimp.teamRulesFolder` has scope `machine`, so a project cannot choose the folder.

---

## 13. 🖥️ Presentation Layer

### 13.1 Dashboard

`dashboardView.ts` is a pure function from `MigrationSessionState` to HTML sections; the `html` template escapes every inserted value. `DashboardPanel` sends only changed sections; the page script keeps focus, open sections and typed text.

- 🔒 The content security policy allows only the bundled script and style sheet.
- 🎛️ A message from the page can only select an entry from a **fixed command table**. Commands check their arguments and ask for confirmation as everywhere else, so the page cannot approve or apply anything by itself.
- 📊 Each rule counts once in the chart, at the first release line on the path that has the change.
- 🎨 The Compatibility section is a card tinted by the overall risk; progress steps are colored cards, with the next step tagged **Next** <kbd>0.18</kbd>.
- 🧪 Sections for [tests of changed files](#101-tests-of-changed-files) and [review decisions](#117-review-decisions); the import confirmation for rule packs states the [fix evidence](#83-fix-evidence).

### 13.2 Editor assistant

`MigrationAssistant` analyzes open files with the same rules as the project analysis. `createHints` keeps the uses that matter for the selected plan and offers a change only if its result works at the current stage.

> [!NOTE]
> A **Quick Fix** is an edit of the open editor that the developer starts, can undo and saves; it is the only place that creates a `WorkspaceEdit`. Only files that the project analysis reads are checked, so secret files and other folders stay out.

### 13.3 Path scan

`cimp.scanPath` (right-click a file or folder) refreshes the project analysis first, because versions and cross-file links decide what one file needs; unchanged files come from the cache. `scanPath` then limits findings and changes to that path. `toScanPath` accepts only paths inside the open folder. A handover can be limited the same way.

---

## 14. 🔐 Security Architecture

### 14.1 Trust boundaries

```mermaid
flowchart LR
    subgraph EXT["🧩 CIMP extension host"]
        CORE["🧠 Core engine"]
        WV["🖥️ Dashboard webview<br/>(CSP locked)"]
    end
    WS[("📁 Workspace")]
    SEC[("🔑 Secret files<br/>.env, .npmrc, keys")]
    BR["📦 Bundled rules"]
    IR["📥 Imported / team / learned packs"]
    TL["🔧 Project tools"]
    NET(("🌐 Internet"))

    CORE -->|guarded read| WS
    CORE -->|approved, hash-checked writes| WS
    CORE -->|read| BR
    CORE -->|parse as data only| IR
    CORE -->|direct process, no shell, user-selected| TL
    WV -->|fixed command table| CORE
    CORE -. name only, never opened .-> SEC
    CORE -. prohibited .-> NET
    TL -. not provided by CIMP .-> NET

    classDef danger fill:#dc2626,stroke:#7f1d1d,color:#fff
    classDef core fill:#4f46e5,stroke:#312e81,color:#fff
    class SEC,NET danger
    class CORE core
    style EXT fill:#eef2ff,stroke:#4f46e5
```

### 14.2 Controls

| Threat | 🛡️ Control |
| :--- | :--- |
| 📤 Data exfiltration | No network code, no telemetry; enforced by architecture and offline tests |
| 🔑 Secret exposure | `.env`, `.npmrc`, keys, `secrets`/`credentials` folders listed by name only, never opened |
| 📄 Code leakage in artifacts | Reports, logs, task lists and lint records contain files, lines and API names, never source |
| ☠️ Malicious rule pack | Literal-only parsing; no functions, calls or imports; full-set validation before storage |
| 🪤 Malicious `learned.json` in a project | Waits for review in a modal dialog; must pass its examples and context checks; high risk |
| 💉 Webview injection | Escaped templates, strict CSP, fixed command table, core-enforced approvals |
| 🐚 Shell injection | Processes started directly with argument arrays; no shell; npm commands only typed, never run |
| 🧭 Path traversal | `WorkspaceFiles` and `toScanPath` enforce the workspace boundary; handover paths checked for unsafe characters |
| 🚧 Untrusted workspace | No scan until the workspace is trusted |
| 🧨 Tampered team-folder files | Each pack checked on its own; broken snapshots and answers treated as absent |
| 🎭 Project chooses its own team folder | `cimp.teamRulesFolder` is machine-scoped |

### 14.3 Write surface

| ✍️ Writer | Writes to | Condition |
| :--- | :--- | :--- |
| `WorkspaceWriter` | Project source and configuration | Approved changes, hash-verified, atomic |
| Editor Quick Fix | Open editor buffer | Developer action; developer saves |
| `RunStore` | Extension storage | Snapshots and run records |
| `TaskFolder` | Team folder (handover) | Task lists, check program |
| Check program | Project files changed by the assistant | Project's own ESLint `--fix` only |
| `TeamFolder` / `KnowledgeBase` | Team folder, extension storage | Rule packs |

---

## 15. 📦 Deployment View

| Aspect | Design |
| :--- | :--- |
| 📦 Package | Single `.vsix` (bundled with esbuild into `dist/extension.js` and `dist/check.js`) |
| 🏠 Host | VS Code 1.90+ extension host, `extensionKind: workspace` (runs where the code is, including remote) |
| ⚡ Activation | On commands and views; the TypeScript compiler loads on the first analysis |
| 💾 Persistent data | VS Code global storage: imported/learned packs, run records, snapshots |
| ☁️ Shared data | Team folder (synchronized by the organization's file sync client) |
| 🔌 Dependencies at runtime | **None external**; release data and rules are bundled |
| ⚙️ Configuration | `cimp.teamRulesFolder` (machine scope) |

---

## 16. 🗂️ Codebase Structure

<details>
<summary><b>📂 Expand the source tree</b></summary>

```text
src/
├── extension.ts               composition root
├── check.ts                   offline check program for Claude handovers
├── commands/                  VS Code command handlers
├── providers/                 dashboard/, sidebar/, editor/, preview/, report/
├── core/
│   ├── contracts.ts             ports
│   ├── migration-orchestrator/  MigrationSession
│   ├── migration-planner/       plans, validation requirements, comparison
│   ├── project-discovery/       scanner, tools, flags
│   ├── version-management/      parsing, detection, catalog, targets, runtime probe
│   ├── confidence/              assessChange, compareWithBaseline
│   ├── handoff/                 task lists, answers, review decisions, check logic, lesson guide, TaskFolder
│   ├── live-analysis/           editor hints
│   ├── path-scan/               scan of one file or folder
│   ├── reporting/               Markdown reports
│   ├── migration-executor/      applying and rolling back changes
│   └── workspace/               read and write guards, encodings, secret-file rules
├── codemod/                   parser/, transformer/, generator/, SourceCodeAnalyzer, testExample, fixEvidence (evidence gate)
├── configuration/             runtime-config/, docker/, ci-cd/; proposed changes
├── dependency/                lockfile-analyzer/, compatibility/
├── rules/                     loader/, registry/, matcher/, imported/ (KnowledgeBase, TeamFolder, sync, lessons)
├── rollback/                  snapshots and run records
├── validation/                checks, local tools, lint, related tests and runners, problems, process runner
├── models/                    shared data types
└── utils/

migration-rules/node/
├── releases/                  release catalog (generated)
├── deprecated-apis/           rule pack (generated)
├── removed-apis/              rule pack (generated)
├── runtime-config/            removed flags (generated)
├── compatibility/             native ABI (generated), runtime behavior (by hand)
└── source-rules/              API use in code, fixes and known solutions (by hand)

scripts/                       bundling, data generation, VS Code smoke test
resources/dashboard/           dashboard script and style sheet
test/                          unit/, integration/, vscode/, fixtures/
```

</details>

---

## 17. 🧪 Quality Assurance and Fitness Functions

`test/unit/architecture.test.cjs` enforces the architecture **automatically**:

| 🏋️ Fitness function | Rule |
| :--- | :--- |
| 🖥️ UI isolation | Only `commands/`, `providers/` and `extension.ts` import `vscode` |
| 🔁 Acyclic modules | No circular imports |
| 🎯 Controlled side effects | Only listed modules may start processes or write files |
| 🌳 Parser containment | Only `codemod/` uses the TypeScript compiler |

| 🧪 Test level | Scope |
| :--- | :--- |
| Unit | Parsers, planner, registry, codemods, executor, confidence, handoff, team sync |
| Source-rule fixtures | Every source rule has `input`, `negative` and `expected` files |
| Fix evidence | Every bundled fix passes `checkEvidence` on its fixtures: each fix pattern used, negative unchanged, all context checks passed |
| Coverage rule | Every deprecation that can appear in code has an automatic fix or a documented solution |
| Changed-file tests | Import-graph walk, runner detection for Jest, Vitest, Mocha and Node.js, per-file results |
| Integration | End-to-end migrations of fixture projects; offline guarantee |
| End-to-end fixtures | `commonjs-service`, `esm-typescript`, `staged-service`, each with `before` and `after` |
| VS Code smoke | Extension activation and command flows in a real VS Code |

> [!IMPORTANT]
> Each phase must **compile and pass all tests** before the next begins.

---

## 18. 📌 Key Architecture Decisions

| # | Decision | 💭 Rationale | ↪️ Consequence |
| :--- | :--- | :--- | :--- |
| **AD-1** | Core engine free of VS Code APIs | Reuse as CLI or in CI | Adapters in `commands/` and `providers/` |
| **AD-2** | Rules are declarative data, never code | Security and team extensibility | Fixed set of fix actions; complex fixes via `helper` or handover |
| **AD-3** | Real AST analysis with the TypeScript compiler | Precision over text search; follows aliases and re-exports | Larger bundle; compiler loaded lazily |
| **AD-4** | Version-independent analysis, pure planner | Instant target and strategy changes | Analysis caches by content |
| **AD-5** | Hash-bound changes and content-derived file state | Integrity and crash safety without a journal | Decisions reset when code changes |
| **AD-6** | No package installation | Offline and supply-chain safety | npm commands only typed for the developer |
| **AD-7** | AI by handover, not by API call | No network from CIMP; developer stays in control | Requires Claude Code and a team folder |
| **AD-8** | Learned fixes tested and high risk by default | Trust earned by evidence | Risk lowered only by recorded outcomes |
| **AD-9** | Team folder as the single source of learned knowledge | Uses existing enterprise file sync; no server | Three-way sync; conflicts resolved by recency |
| **AD-10** | Honest reporting (`not-checked`, coverage gaps) | Absent knowledge must not look like success | Plans show what was not verified |
| **AD-11** | Lint gate in the handover check <kbd>5.13</kbd> | `DONE` must mean CIMP's Lint check will pass | Check may run the project's ESLint `--fix` on changed files |
| **AD-12** | Content snapshot at `DONE` <kbd>5.13</kbd> | Formatter re-saves must not invalidate answers | `*.done.json` next to each task list |
| **AD-13** | No automatic fix without evidence <kbd>0.19</kbd> | A fix must be traceable, context-aware and proven (see [8.3](#83-fix-evidence)) | Imported fixes need `examples`; stored packs without them are not loaded |

---

## 19. ⚠️ Risks and Known Limits

| Area | 🚧 Limit | 🩹 Mitigation |
| :--- | :--- | :--- |
| Scope | Upgrades only; no CommonJS ↔ ESM conversion | Stated in plans and docs |
| Cross-file resolution | Relative imports only; not path aliases, package names or computed names | Unresolved uses reported, not hidden |
| Behavior changes | Not every runtime behavior change has a source rule | Reported as `not-checked` |
| Validation | Passing checks do not prove the application works | Baseline comparison; per-change outcomes |
| Release data | Snapshot from 2026-12-04 | Newer versions accepted but marked unconfirmed |
| Answer freshness | Without a `DONE` snapshot, changes are detected by file time | Snapshot written by the check at `DONE` |
| Team sync | Concurrent edits of the same pack: newer wins | One lesson per pack limits the impact |
| Tests of changed files | Found through imports, not coverage; four runners; at most 100 files per run | Files beyond the limit are named; full validation stays available |
| Fix evidence | Context checks prove that a fix reads meaning, not that new code behaves like old code | Examples, runtime-equivalence tests for hard cases, the project's own tests |
| Older imported packs | A stored fix without examples is no longer loaded after 0.19 | The reason names the rule; import again with `examples` |

---

## 20. 🗺️ Roadmap

| Phase | Content | State |
| :--- | :--- | :---: |
| **1.** Foundation | Activation, sidebar, discovery, source version detection, target selection | ✅ Implemented |
| **2.** Version intelligence and planning | Breaking-change knowledge, rule registry, direct and sequential plans | ✅ Implemented |
| **3.** AST codemods | Parser, transformations, preview and approval, first automated rules | ✅ Implemented |
| **4.** Execution, validation, rollback | Snapshots, approved changes, configuration migration, local validation | ✅ Implemented |
| **5.** Dashboard and expansion | Webview, history, rule import, editor assistant, path scan, confidence, Claude handover, learned fixes, team sync, lint gate | ✅ Implemented (5.19) |
| **6.** Trust and feedback | Review decisions (6, v0.17.9), tests of changed files (6.1–6.2, v0.18.0), fix evidence and context checks (6.3, v0.19.0) | ✅ Implemented (6.3) |
| 🎯 *Target* | Command-line interface and CI integration on the existing VS Code-free core | 🔜 Planned |

```mermaid
timeline
    title CIMP delivery
    Phase 1 : Foundation
    Phase 2 : Version intelligence : Planning
    Phase 3 : AST codemods
    Phase 4 : Execution : Validation : Rollback
    Phase 5 (5.19) : Dashboard : Claude handover : Learned fixes : Team sync : Lint gate
    Phase 6 (6.3) : Review decisions : Tests of changed files : Fix evidence
    Target : CLI : CI integration
```

---

## 21. 📖 Glossary

<details>
<summary><b>📘 Expand the glossary</b></summary>

| Term | Meaning |
| :--- | :--- |
| **Rule pack** | A data file of migration rules (JSON, or a JS/TS literal) |
| **Source rule** | A rule that detects an API in code and may carry a fix action |
| **`CodeChange`** | One reviewable change in one file, applied completely or not at all |
| **Stage** | One step of a sequential plan, between two stops |
| **Baseline** | The project's check results before the first change for a target |
| **Handover** | Transfer of open work to Claude Code through a task list and check program |
| **Learned fix** | A rule written by Claude, proven by its evidence, shared through the team folder |
| **Fix evidence** | Examples, unchanged code and generated context checks that a fix must pass before CIMP accepts it |
| **Context check** | A variant of an example in which the same text is not the Node.js API (project file, local variable, comment); a fix must not change it |
| **Tests of changed files** | The test files that load a changed file, directly or through other files |
| **Review decision** | A person's note that an entry needing review was read; kept in the team folder |
| **Team folder** | A local folder synchronized by the organization's file sync, holding shared packs and handovers |
| **`fixKey`** | Identity of a fix including a hash of its rule, used to count outcomes |
| **`DONE` snapshot** | Content fingerprints of source files when the check last passed |

</details>

---

<div align="center">

**🧠 CIMP** · Offline by design · Learns once, fixes everywhere

<sub>Architecture document for v0.19.0 (phase 6.3)</sub>

</div>
