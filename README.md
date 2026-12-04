# CIMP: Node.js Runtime Modernization

CIMP (Continuous Intelligence & Modernization Platform) is a VS Code extension that helps you move a Node.js application from its current Node.js version to any version you choose. It works entirely offline.

**Version 0.2.0 is Phase 1, the foundation.** It discovers the project, detects its Node.js version with evidence, and lets you select a target. It does **not** yet find breaking changes, create a migration plan, or change code.

New to VS Code extensions? Start with [GETTING-STARTED.md](GETTING-STARTED.md).

## What it does

- **Detects the source version** from `package.json` (`engines`, `devEngines`, `volta`), `.nvmrc`, `.node-version`, `.tool-versions`, Dockerfiles, Docker Compose, CI configuration, and Serverless, AWS SAM and App Engine files. CI support covers GitHub Actions, GitLab, Azure Pipelines, CircleCI, Bitbucket and Travis.
- **Reports conflicts instead of guessing.** If files disagree, or declare only a range, CIMP shows the evidence and asks you to set the version.
- **Accepts any target version:** `22`, `22.15`, `22.15.0` or a codename such as `Jod`. For each target it shows support status, whether the release exists, whether it is installed on your machine, and which release lines lie in between.
- **Describes the project:** structure, development tools, Node.js runtime flags and likely native dependencies.

## Commands

| Command | Purpose |
| --- | --- |
| CIMP: Analyze Workspace | Scan the project |
| CIMP: Refresh Analysis | Scan again and keep your selections |
| CIMP: Select Target Node.js Version | Choose or type a target; does not rescan |
| CIMP: Override Source Node.js Version | Set the source version yourself |
| CIMP: Clear Source Version Override | Return to the detected version |
| CIMP: Show Discovery Report | Open the full report |
| CIMP: Show Output | Open the log |

## Safety

- CIMP makes no network requests and sends no telemetry.
- It only reads your project. This version contains no code that writes files.
- It never opens files that may hold secrets, such as `.env`, `.npmrc` and private keys. It lists them by name only.
- It opens only the configuration files listed above, the analyzed `package.json` and its npm lockfile. It does not open source files.
- It runs one program: `node --version`, using the Node.js on your `PATH`. It will not run one that is inside the workspace, on a network share, or a version-manager shim.

## Known limits

- Jenkinsfiles, reusable workflow inputs and values that come from outside a file are reported as unresolved.
- Native dependencies are found only in `package-lock.json` and `npm-shrinkwrap.json`, lockfile version 2 or 3.
- Each analysis covers one package. In a monorepo, open a package folder to analyze it on its own.
- Release data is a snapshot from 2026-12-04. Newer versions are accepted but marked as unconfirmed.
- Selections are kept until the VS Code window is closed or reloaded.

## Develop

You need Node.js 22 or later and VS Code 1.90 or later.

```powershell
npm install           # once; the only step that uses the network
npm test              # build, then unit, fixture and offline tests
npm run test:vscode   # smoke test in your installed VS Code
npm run package       # creates cimp-0.2.0.vsix
```

Press `F5` to open an Extension Development Host with CIMP loaded.

To update the release data, download the two files named in `scripts/build-release-lines.mjs` and run that script. See `CIMP-Architecture.md` in the source folder for the design.
