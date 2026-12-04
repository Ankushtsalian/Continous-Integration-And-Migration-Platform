# Build Prompt: CIMP VS Code Extension

Act as a principal software architect and senior VS Code extension developer.

Build **CIMP (Continuous Intelligence & Modernization Platform)** as a production-quality, fully offline VS Code extension for analyzing and migrating Node.js codebases.

## Primary Objective

Create a modular TypeScript extension that can:

1. Discover a project and its configuration.
2. Detect technologies and conflicting version indicators.
3. Let the user choose migration targets.
4. Generate a migration plan from local rules.
5. Preview and apply approved AST-based transformations.
6. Run locally available validation tools.
7. Preserve changes with snapshots and rollback.
8. Present results in a professional sidebar and webview dashboard.

The codebase must be designed so the migration engine can later be reused by a CLI or other interface. It must not depend on VS Code APIs.

## Absolute Offline Constraint

The extension must make no network requests and have no telemetry, analytics, cloud API, external AI, remote package lookup, or remote code execution dependency.

The extension must:

- Process source code only inside the authorized workspace.
- Bundle all runtime libraries and migration knowledge needed by the implemented features.
- Use only project-local or already-installed tools for validation.
- Never attempt to install packages or retrieve package metadata.
- Never read, transform, or transmit secret values from `.env` or other secret-bearing files.
- Still work with network access completely disabled.
- Add an offline test that fails if an outbound network call is attempted.

## Supported Initial Technologies

Implement the architecture for all of these technologies, then implement concrete rules incrementally:

- Node.js: 16 to 18, 18 to 20, 20 to 22
- React: 17 to 18, 18 to 19
- Next.js: 12 to 13, 13 to 14
- Express.js: 4 to 5
- TypeScript major/minor upgrades
- JavaScript to TypeScript migrations
- Deprecated APIs and dependency migrations

Do not claim support for a migration rule unless fixtures and tests prove it.

## Required Capabilities

### 1. Project Discovery

Scan a workspace without modifying files. Detect:

- `package.json` and lockfiles
- Node.js and framework versions
- TypeScript configuration
- Source and test directories
- Build and test scripts
- Webpack, Babel, ESLint, Jest, Next.js, Docker, and environment configuration
- Installed dependencies and package compatibility indicators

Return structured project metadata and a report. Warn about missing or conflicting version evidence; do not guess when indicators conflict.

### 2. Version Detection

Detect versions from:

- `package.json`
- `engines`, `nvmrc`, and `.node-version`
- Framework and TypeScript dependencies
- Relevant local configuration

Allow manual overrides. Preserve evidence and confidence for every detected value.

### 3. Migration Planning

Provide technology, current version, target version, and migration scope selectors.

For multi-step migrations, calculate intermediate steps and merge rules in the correct order.

Direct and sequential strategies must be distinct, inspectable plans. The plan must identify affected files, breaking changes, manual tasks, risks, validation needs, and unresolved limitations.

### 4. Rule-Based Migration Engine

Every migration rule must include:

- Unique rule ID
- Technology
- Source and target versions
- Description
- Detection logic
- Transformation logic
- Severity
- Confidence
- Risk classification
- Validation logic
- Rollback information

Rules must be independently maintainable and stored outside the engine. Support JSON and local JavaScript/TypeScript rule packs. Allow importing a local rule pack by path.

### 5. AST Transformation Engine

Use the TypeScript Compiler API or an appropriate JavaScript AST library for source transformations.

Support:

- Import changes
- API and method replacements
- Function signature changes
- Syntax updates
- Configuration updates
- Deprecated dependency-related source changes

Preserve comments and formatting wherever possible. Do not use regex-only transformations for JavaScript or TypeScript source.

Before applying changes:

- Show affected files.
- Show original and proposed code.
- Support approve/reject per transformation.
- Require explicit approval for high-risk changes.
- Never silently modify a file.

### 6. Dependency Analysis

Analyze `package.json` and lockfiles locally. Identify outdated or deprecated dependencies only when reliable local metadata or bundled rules are available.

Do not modify lockfiles unless the required package metadata and package-manager tooling are locally available. Report unavailable or unverifiable information explicitly.

### 7. Validation

Use project-local or already-installed validation tools. Support:

- Syntax validation
- TypeScript compilation
- ESLint
- Unit and integration tests
- Build scripts
- Dependency consistency checks
- Deprecated API rechecks

Never automatically install dependencies or global tools.

### 8. Snapshot and Rollback

Before migration:

- Create a snapshot outside the source tree or in an ignored local workspace directory.
- Record original contents and modification metadata.
- Maintain an execution log.
- Track every applied change.

Provide rollback for all changes or selected files. Do not overwrite a file changed outside the approved migration workflow without detecting and reporting the conflict.

## VS Code Experience

Create:

- An activity bar container
- A migration dashboard
- Technology and version panels
- Source/target selectors
- Migration plan viewer
- Side-by-side or original/proposed code preview
- Execution progress
- Validation report
- Migration history
- Existing commands for analysis and migration actions

Use VS Code native APIs and webview patterns. The UI must remain responsive and must not perform blocking workspace traversal or transformation work on the VS Code UI thread.

## Recommended Architecture

```text
src/
  extension.ts
  commands/
  core/
  codemod/
  rules/
  dependency/
  validation/
  rollback/
  providers/
  models/
  utils/
migration-rules/
test/
fixtures/
```

Separate concerns cleanly:

- `core/`: migration orchestration and project-independent logic
- `codemod/`: AST parsing, transformations, and generation
- `rules/`: registry, loader, matching, and execution
- `dependency/`: package and lockfile analysis
- `validation/`: local syntax, type, test, and build checks
- `rollback/`: snapshots, change tracking, and rollback
- `providers/`: VS Code UI adapters

Use strong TypeScript types, dependency injection, SOLID principles, structured logging, and recoverable error handling. Avoid circular dependencies and VS Code-specific types in the core engine.

## Engineering Constraints

- Strongly typed public interfaces
- No placeholder implementations
- No fake migration success
- No silent failures
- No broad catch blocks without contextual logging
- No source-code reads outside the workspace root
- No secret content in logs or reports
- Preserve user formatting and comments
- Path handling must be cross-platform
- Commands and file operations must be authorized and workspace-bound
- External package dependencies must be minimized and bundled if required at runtime

## Incremental Delivery

Do not implement the complete platform in one step. Complete and validate one phase at a time.

### Phase 1: Foundation

- Extension activation/deactivation
- Sidebar and commands
- Workspace discovery
- Structured project metadata
- Unit and fixture tests
- Offline smoke test
- Build and run instructions

Stop after Phase 1 and report implemented files, design decisions, risks, test results, and the exact next phase.

### Phase 2: Detection and Planning

- Technology and version detection
- Manual overrides
- Local rule registry
- Migration plan generation
- Detection and planning tests

### Phase 3: AST Codemods

- AST parser and transformer infrastructure
- Preview and approval workflow
- First concrete migration rule packs
- Before/after fixtures
- Negative and rollback tests

### Phase 4: Execution, Validation, and Rollback

- Approved change application
- Snapshot and change tracking
- Local validation runners
- Rollback commands
- Execution and rollback tests

### Phase 5: Dashboard and Expansion

- Professional webview dashboard
- Migration history
- Remaining framework and TypeScript support
- Additional rule packs
- End-to-end fixture migrations

Do not proceed to a later phase without implementing and validating the current phase.

## Testing Requirements

Add automated tests for:

- Project discovery
- Version detection and conflicts
- Rule matching and ordering
- AST transformations
- Dependency analysis
- Migration execution
- Snapshots and rollback
- Validation
- File boundary enforcement
- Offline behavior

Each migration rule must have:

- Input fixture
- Expected output fixture
- Positive validation test
- Negative test
- Manual-task or unsupported-case test where applicable

## Implementation Process

Before writing code:

1. Inspect the workspace and existing files.
2. Identify technical and offline risks.
3. Explain architecture and module responsibilities.
4. Define interfaces between the core engine and VS Code providers.
5. Present a concise implementation plan.

For every phase:

- Generate complete, compilable TypeScript.
- Include setup and development scripts.
- Explain why key design decisions were made.
- Provide complete file paths.
- Add tests and fixtures.
- Run the smallest relevant test suite, then the full suite for the completed phase.
- Compile and verify the extension package.
- Report unresolved limitations explicitly.

## Definition of Done

The extension is complete only when:

- It runs without network access.
- Discovery does not modify source files.
- All detected values include evidence or clearly report uncertainty.
- Every transformation is previewable and explicitly approved.
- High-risk transformations are blocked until approval.
- Snapshots and rollback are verified.
- Validation reports distinguish passed, failed, warning, and manual states.
- The core engine has no VS Code runtime dependency.
- Tests cover discovery, detection, planning, transformations, rollback, and offline behavior.
- Setup and usage instructions are complete.
