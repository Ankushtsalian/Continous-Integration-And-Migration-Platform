# CIMP: Why This Tool Matters

**A one-page brief for the team and leads: what CIMP does, what sets it apart, and how to demo it in 5 minutes.**

> **In one sentence:** CIMP upgrades any Node.js application to any newer Node.js version from inside VS Code, fully offline. It fixes code and configuration automatically, proves the result with the project's own tests, and can roll everything back. Each problem it solves once becomes an automatic fix for the whole team.

---

## 1. The problem it solves

Every team runs Node.js services that fall behind: Node 14, 16 and 18 are out of support, and each upgrade means:

- Finding out which version a project really uses (`package.json`, `.nvmrc`, Dockerfile and CI often disagree).
- Reading years of release notes to learn what was deprecated, removed or changed in between.
- Searching the code by hand for affected APIs, then fixing them one by one.
- Updating Dockerfiles, CI pipelines and deployment files.
- Hoping the tests catch what was missed, with no easy way back.

This is slow, repetitive, risky work, and every team repeats it for every service. **CIMP turns it into a reviewed, repeatable, reversible process.**

---

## 2. What makes CIMP stand out

### ⭐ 1. It learns: the team never solves the same problem twice

This is the core idea, and no ordinary migration tool has it.

```text
CIMP can't fix it ─► Claude Code fixes it once ─► CIMP tests the fix ─► saved as a rule
        ▲                                                                     │
        └──────────── next project: automatic fix, free, offline ◄────────────┘
```

- What CIMP cannot change safely goes to Claude Code as a short task list with a check program. Claude works until the check prints `DONE`.
- Claude writes down every reusable fix. CIMP **saves it only with evidence**: the fix must turn its example into exactly the expected code, and leave the same text alone where it is not the Node.js API (see ⭐ 3).
- The fix is shared through the **team folder** (OneDrive, SharePoint or a network drive), which is the source of truth: the team's rules **come in by themselves**, and a person **shares** their own with one click.
- From then on, everyone on the team gets that fix **automatically, offline, at no cost**. AI is paid for once per problem, not once per project.
- Trust grows with evidence: a learned fix that passed in 3 migrations, never failed, and is covered by tests moves from high to medium risk.

**For leads:** AI spending goes down as the team's knowledge grows, and that knowledge stays with the team when people leave.

### ⭐ 2. Fully offline and secure by design

| Guarantee | What it means |
| --- | --- |
| No network, no telemetry | Usable on restricted and air-gapped machines and on client code under NDA |
| Code is parsed, never run | Analysis cannot trigger side effects |
| Secrets are never opened | `.env`, `.npmrc`, keys and `secrets`/`credentials` folders are listed by name only |
| Reports quote no code | Logs and task lists name files, lines and APIs only |
| Rule packs are data | Imported and shared rules are checked, never executed |
| Locked-down dashboard | It loads only CIMP's own files and can only start a fixed list of commands |

### ⭐ 3. Real code understanding, not text search

- A real **JavaScript and TypeScript parser** finds Node.js APIs through `require`, `import`, destructuring, aliases and renamed variables.
- It **follows APIs across files**, for example a helper module that re-exports `util.isArray`.
- Each edit changes only the affected expression. Formatting and comments stay as they were, and the result is parsed again before it is offered.
- **No automatic fix without evidence.** Three principles hold for every rule, built in, imported or learned: it says *what* changed, *why* and *when*; it understands the code, not just the text; and it proves itself. CIMP runs each fix on its examples and on **context checks** it builds itself, in which the same code is a project file, a local variable or a comment. A fix that touches any of them is refused. All 75 built-in fix rules pass 140 such checks.

### ⭐ 4. Deep, built-in Node.js knowledge

| | |
| --- | --- |
| **496** bundled rules | Deprecated and removed APIs, changed behavior and defaults, removed flags, native addons |
| **166** source rules | Detect affected code precisely |
| **75** automatic fixes | For example `new Buffer('x')` → `Buffer.from('x')` |
| **Node.js 4 → 26** | Any source and any target, with every release in between covered |
| **100%** | Every deprecation that can appear in code has an automatic fix or a documented solution, and a test enforces this |

Even hard cases are handled safely. Removed functions such as `crypto.createCipher()` are replaced with code that gives the **same result**, so existing encrypted data stays readable.

### ⭐ 5. Safety first: nothing changes without you

- **Every change is reviewed:** a before and after view, a risk level, and a confidence with its reason. High-risk changes need their own approval, and the core enforces this, not only the UI.
- **All or nothing:** a change set is written to every file or to none.
- **Rollback at any time**, for the whole migration or for single files. A rollback **never overwrites a file you edited afterwards**.
- **Crash-safe:** an interrupted migration can be recovered.
- **It never installs packages.** npm commands are only typed into a terminal for you to start.

### ⭐ 6. Proof, not hope

- **Validation** runs syntax, remaining-API, dependency, type, lint, build and test checks with the tools the project already has. Build and tests count only on the target Node.js version.
- **Check Before Migration** records a baseline, so CIMP can tell **new failures from old ones**. An existing failing test does not block the upgrade.
- **Tests of changed files:** right after Auto-fix or Claude's work, one click runs only the tests that load the changed files, with Jest, Vitest, Mocha or the Node.js test runner. Tests that fail go back to Claude, whose check does not print `DONE` until they pass.
- **Honest reporting:** anything CIMP did not check is listed as *Not checked*, never shown as a clean result.

### ⭐ 7. The whole project, not just the code

| Area | Covered |
| --- | --- |
| Version files | `package.json` (`engines`, `devEngines`, `volta`), `.nvmrc`, `.node-version`, `.tool-versions` |
| Containers | Dockerfile, Docker Compose |
| CI/CD | GitHub Actions, GitLab, Azure Pipelines, CircleCI, Bitbucket, Travis |
| Deployment | Serverless, AWS SAM, App Engine |
| Dependencies | npm (v1 to v3 lockfiles), pnpm; packages whose `engines` exclude the target |
| Monorepos | Every package analyzed together, and validation runs in each package's folder |

If the version files disagree, CIMP **shows the evidence and asks** instead of guessing.

### ⭐ 8. Built into the daily workflow

- **Dashboard:** the whole migration on one page.
- **In the editor:** outdated code is underlined while you type. The light bulb (`Ctrl+.`) fixes one place or the whole file, and fix-on-save is available.
- **Right-click any file or folder** to scan and fix only that path.
- **Two strategies:** *direct* (one jump) or *sequential* (a stop at each LTS release that needs a fix, one step at a time), compared side by side.
- **Shared review decisions:** entries that need a person can be marked as reviewed. The decision is kept in the team folder, so nobody reviews the same entry twice, and it no longer goes to Claude.

### ⭐ 9. Extensible by the team

Teams can add rules for their **own libraries, base images and conventions** as JSON, JavaScript or TypeScript rule packs, with no code change to CIMP. These rules appear in plans, the dashboard and reports just like the built-in ones.

---

## 3. How it compares

| Need | Manual upgrade | Generic AI chat | Basic codemod | **CIMP** |
| --- | :---: | :---: | :---: | :---: |
| Finds the real source version from all files | ❌ | ❌ | ❌ | ✅ |
| Knows every Node.js change between two versions | ❌ | ⚠️ may guess | ⚠️ partial | ✅ 496 rules |
| Works offline, sends no code | ✅ | ❌ | ✅ | ✅ |
| Fixes code **and** Docker, CI and deployment | ⚠️ by hand | ⚠️ | ❌ | ✅ |
| Per-change review with risk and confidence | ❌ | ❌ | ❌ | ✅ |
| Rollback that protects later edits | ❌ | ❌ | ❌ | ✅ |
| Validation against a pre-migration baseline | ❌ | ❌ | ❌ | ✅ |
| Learns, and shares fixes with the team | ❌ | ❌ | ❌ | ✅ |
| Every automatic fix proven by examples and context checks | ❌ | ❌ | ⚠️ tests by hand | ✅ |
| Runs only the tests affected by a change | ❌ | ❌ | ❌ | ✅ |
| Repeatable cost per project | High | Paid every time | Low | **Near zero, falling over time** |

---

## 4. Value for the organization

| Benefit | Why |
| --- | --- |
| **Faster upgrades** | Detection, planning and most fixes are automatic. People review instead of searching |
| **Lower risk** | Reviewed changes, baseline validation, and rollback that protects later edits |
| **Compliance and security** | No network, no telemetry, secrets untouched. Suitable for sensitive codebases |
| **Lower AI cost** | Claude is asked once per problem, and every later project gets the fix for free |
| **Knowledge that stays** | Fixes live as tested rule packs in the team folder, not in one person's head |
| **Trust in automation** | No fix runs without evidence, whether it comes with CIMP, from a team or from Claude |
| **Consistency** | Every service is upgraded with the same rules and the same safety checks |
| **Out-of-support runtimes removed** | Makes it practical to keep every service on a supported Node.js LTS |

---

## 5. Five-minute demo script

| Step | Action | Point to make |
| --- | --- | --- |
| 1 | Open a Node 14 project, then run **CIMP: Open Dashboard** | Version detected from every file. Conflicts are shown with evidence |
| 2 | Select target `22` | Support status, installed check, every release in between |
| 3 | Open **Compare Direct and Sequential Plans** | Two strategies, side by side |
| 4 | Show a code change: `new Buffer()` → `Buffer.from()` | Before and after, risk, confidence and its reason |
| 5 | Type deprecated code in the editor, then press `Ctrl+.` | Live hints and a one-click fix |
| 6 | Select **Auto-fix**, then **Test Changed Files**, then **Validate Project** | Code, Dockerfile and CI updated; only the affected tests run first; checks marked *new* or *as before* |
| 7 | Select **Roll Back Migration** | Everything back. Safe to try |
| 8 | Show **Fix open issues with Claude** and the team folder | **The differentiator:** solved once, automatic for everyone |
| 9 | Import the example pack from [RULE-PACKS.md](RULE-PACKS.md#evidence-for-a-fix), then again with its `examples` removed | **Trust:** the first import names its evidence; the second is refused, because no fix runs without proof |

Projects ready for the demo are in `test/fixtures/end-to-end` (`commonjs-service`, `esm-typescript`, `staged-service`), each with a `before` and an `after` state.

---

## 6. Engineering quality

- About **19,000 lines** of TypeScript. The core engine has **no VS Code dependency**, so it can be reused by a CLI or in CI.
- Tests at unit, fixture, integration, end-to-end and VS Code smoke level. **Every source rule has its own fixture** with `input`, `negative` and `expected` files, and a test fails for any fix that its fixture does not use or that fails a context check.
- Atomic file writes, hash-checked changes (a decision never carries over to edited code), and crash recovery.
- Ships as a single `.vsix` and installs in seconds.

---

## 7. Honest limits

Being clear about these builds trust. Full list in [README.md](README.md#known-limits).

- Upgrades only. It does not convert between CommonJS and ES modules.
- APIs are followed across relative imports, not through path aliases, monorepo package names or computed names.
- Not every Node.js behavior change has a source rule. Those are listed as *Not checked*, never hidden.
- Passing validation does not prove the application works. It proves the checks that ran passed.
- Release data is a snapshot from 2026-12-04. Newer versions are accepted but marked as unconfirmed.

---

## 8. Getting started

1. In VS Code, open **Extensions** > **...** > **Install from VSIX...** and select `cimp-<version>.vsix`.
2. Open a Node.js project and run **CIMP: Open Dashboard**.
3. Optional, for the team: run **CIMP: Select Team Rules Folder** and choose the shared SharePoint or OneDrive folder.

More: [GETTING-STARTED.md](GETTING-STARTED.md) · [RULE-PACKS.md](RULE-PACKS.md) · [CIMP-Architecture.md](CIMP-Architecture.md)
