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
    UI["Sidebar, commands, report"] --> MS["MigrationSession"]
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
```

- **`MigrationSession`** publishes immutable state. It caches the analysis, so changing the target or the source override never rescans the project.
- **`WorkspaceFiles`** is the only way the core reads file content. It enforces the workspace boundary, secret-file exclusion and size limits.
- **Configuration parsers** are pure functions from text to version declarations. They know file formats, not version rules.
- **`SourceVersionDetector`** compares declarations as semver ranges. Two that cannot both be true are a conflict, and then no version is chosen. Hints (`@types/node`, the local runtime) never decide.
- **`ReleaseCatalog`** annotates versions with release facts. It does not limit which source and target can be combined.

Interfaces for planning, codemods, validation and rollback will be added with their implementations, so that each one is shaped by working code.

### Intermediate releases

`ReleaseCatalog.linesBetween(source, target)` returns every known release line after the source, up to and including the target, in order. Phase 2 will collect the rules for each of those lines. A direct plan merges them; a sequential plan groups them by stage.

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
  providers/                 sidebar, report, version picker, log adapter
  core/
    contracts.ts             ports
    migration-orchestrator/  MigrationSession
    project-discovery/       scanner, tools, flags, native dependencies
    version-management/      version parsing, detection, catalog, targets, runtime probe
    reporting/               Markdown report
    workspace/               read guard and secret-file rules
  configuration/             parsers: runtime-config/, docker/, ci-cd/
  models/                    shared data types
  utils/
migration-rules/node/releases/  release catalog
scripts/                     bundling, catalog generation, VS Code smoke test
test/                        unit/, integration/, vscode/, fixtures/
```

`commands/`, `providers/` and `extension.ts` may import `vscode`; nothing else may. `test/unit/architecture.test.cjs` enforces this, the absence of circular imports, and which modules may start processes.

## 9. Implementation Plan

| Phase | Content | State |
| --- | --- | --- |
| 1. Foundation | Activation, sidebar, discovery, source version detection, target selection, tests | Implemented |
| 2. Version intelligence and planning | Breaking-change knowledge, rule registry, direct and sequential plans, comparison | Next |
| 3. AST codemods | Parser, transformations, preview and approval, first rule packs | Planned |
| 4. Execution, validation, rollback | Snapshots, applying approved changes, configuration migration, local validation | Planned |
| 5. Dashboard and expansion | Webview, history, more rule packs, local rule import | Planned |

Each phase must compile and pass its tests before the next one begins.
