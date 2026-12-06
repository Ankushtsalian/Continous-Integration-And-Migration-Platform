# Changelog

## 0.19.0 (unreleased)

**In short:** every automatic fix now proves it works, CIMP checks 11 more Node.js changes itself, and multi-step upgrades go one version at a time.

### Before you update

- **Imported packs need examples.** An imported pack with an automatic fix but no example is no longer loaded. CIMP names the rule: import the pack again with `examples` (see [RULE-PACKS.md](RULE-PACKS.md#three-rules-that-every-pack-meets)). Learned fixes keep working: their example now sits on the rule itself.

### New

#### Every automatic fix shows evidence

CIMP now holds every rule to three principles: a rule says what changed, why and when; a fix understands the code and not only the text; and every automatic fix shows evidence that it works.

- **Examples on rules.** Source rules can carry `examples` (`before` and `after`) and `unchanged` code. A fix in an imported or shared pack needs at least one example, and every fix pattern of a rule needs one that uses it.
- **Context checks.** CIMP makes its own variants of each example, in which the same text is not the Node.js API: the module becomes a file of the project, a global becomes a local variable, and the code moves into a comment. A fix that changes any of them is refused.
- **Same checks everywhere.** They run for fixes from a file, from the team folder and from Claude, which can now also list `unchanged` code in `learned.json`.
- **Visible at import.** The import confirmation says how many examples and context checks the fixes passed.

#### Fewer searches left for Claude

CIMP now checks 11 more changes itself, which were "Not checked by CIMP" before. If it finds nothing, they no longer go to Claude. If it does, it names the places:

| Change | What CIMP looks for |
| --- | --- |
| DEP0068 | `node debug` in scripts and Dockerfiles (new detection kind `node-command`) |
| DEP0148 | Folder mappings that end with `/` in `exports` and `imports` of package.json (new detection kind `package-exports`) |
| DEP0155 | Imports of a folder of a package, such as `pkg/lib/` (new match `folder-import`) |
| DEP0149 | `.connection` of an HTTP request |
| DEP0157 | Stream classes that a stream implementation extends |
| DEP0167 | Weak Diffie-Hellman groups |
| DEP0162 | `fs.write*()` |
| DEP0164 | `process.exit()` and `process.exitCode` |
| DEP0152 | Performance entries |
| DEP0163 | `diagnostics_channel` |

- Values that CIMP cannot judge, such as a variable, are listed for review.
- Node-API callbacks (DEP0168) are now only a question for projects with native addons.
- Source rules can match an assignment with `use: "assign"`, such as `process.exitCode = value`.

### Improved

#### One version step at a time

The dashboard shows only the fixes of the current step, for example Node.js 16 to 18, and Auto-fix, Approve and Claude work on that step only. Once Auto-fix and Claude have fixed everything in it, the dashboard asks to continue, for example **Continue: Node.js 18 to 22**.

- The plan skips LTS versions where nothing needs fixing, so the next step starts at the next version that needs a fix.
- Entries of a later step have no Claude button, and the editor quick fix explains why.
- The plan remembers the version it moved the project to, so applying a step no longer makes an earlier stop come back.
- **Continue** and **Switch to the direct plan** appear only once Auto-fix and Claude have nothing left in the step. Entries that only need your review do not hold the step.
- Once every change of the step is approved, only **Apply** is offered, because Auto-fix would do the same. **Preview approved changes** shows only the changes of this step, as Apply writes them.
- The note next to the Claude button names only what its list holds: fixes by hand, entries to review, or both.
- **The handover to Claude ends by itself.** When Claude's check prints DONE, CIMP refreshes the analysis and ends the handover, keeping Claude's changes, and offers the next step. Nobody has to end it, also when Claude only answered and changed no file. The changes stay in the history, where they can be reviewed and rolled back. While Claude works, the Changes tab says so.
- With a scanned path, the Changes tab says when the path is done and offers **Show the whole project**, where the next step is offered.

#### Team folder: you decide what to share

The team folder is the source of truth. The team's rules still come in by themselves, now also when you come back to VS Code.

- **Sharing is your choice.** Your own rules, your removals and what Claude solved no longer go into the folder by themselves. They wait until you choose **Share with team** (dashboard) or **CIMP: Share Rules with Team**, and the dashboard counts what waits.
- **The team wins on conflicts.** If the team changed a pack that you changed too, the team's version comes in.
- **Sync status at a glance.** The dashboard shows when the folder was last checked and marks a failure, for example a folder that OneDrive has not synchronized.
- **Get it now.** **CIMP: Get Team Rules Now** takes the team's rules over at once.
- **Select the folder in OneDrive or by its link.** **CIMP: Select Team Rules Folder** asks how: pick a folder in one of the OneDrive folders or synchronized SharePoint libraries that CIMP finds on this computer, or paste the OneDrive or SharePoint link of the folder. CIMP finds where OneDrive keeps that link, also as a shortcut in My files. If the folder is not synchronized yet, CIMP opens the link in the browser to choose **Sync**, and finds it again afterwards. CIMP still opens no connection itself: it only reads where OneDrive notes its folders.

#### A Claude button that says what it asks for

Changes that CIMP cannot check are searches, not fixes, and the button now tells them apart:

- With open issues: "Fix 3 open issues with Claude", plus "Claude also checks 6 changes that CIMP cannot check".
- With nothing to fix: "Ask Claude to check 6 changes that CIMP cannot check".

#### A dashboard in tabs

The dashboard no longer stacks 13 sections in one long page. The project, the versions, the progress and the changes by release stay at the top, and below them a tab bar, which stays in view while you scroll, shows one task at a time: **Plan**, **Fix** (scan, changes, proposed changes by file), **Validate**, **History**, and **Evidence**. Rule packs and the team folder are always shown below the tabs.

- **Counts on the tabs.** Fix shows how many changes are open, Validate how many checks failed, History how many migrations there are. A tab with nothing in it is hidden.
- **Steps open their tab.** Click a progress step, for example Review or Validate, to go where it is done.
- **One set of buttons.** Auto-fix all, Approve and Apply are shown once, above the list of changes, and no longer again under Proposed changes.
- The dashboard remembers the open tab, and a scan from the explorer opens the Fix tab.

#### Clear the migration history at once

- **Clear history** in the dashboard's Migration history, or **CIMP: Clear Migration History**, deletes all migrations of the workspace with their saved originals after one question. The project does not change. A migration that was interrupted, or whose changes from Claude still wait for review, stays until you decide about it.

### Fixed

- **Claude's answers stay answered.** An answer such as "not used" was opened again as soon as any source file changed, also when Claude itself changed the file for a later version step. Now a change that a later DONE of the check saw keeps the answer. A change after the last DONE, by a person or a tool, still reopens it.
- **Every bundled fix is tested.** Four bundled fixes had no test that used them: `fs.X_OK`, `sqlite.StatementSync`, `require('_stream_passthrough')` and `require('_stream_writable')`. Their fixtures now cover them, and a test fails for any fix that no example uses.

### Documentation

- README, Getting Started, the Executive Brief and the architecture document now describe review decisions (0.17.9), tests of changed files (0.18.0) and fix evidence (0.19.0). The architecture document has new sections 8.3, 10.1 and 11.7 and decision AD-13.
- The example pack in RULE-PACKS.md is complete and importable, and a test checks that its fix passes its evidence.

## 0.18.0 (2026-12-06)

### New

- **Tests of changed files.** CIMP can now run only the tests that load the files that Auto-fix or Claude changed, instead of the whole test suite:
  - A new dashboard section, **Tests of changed files**, lists the changed files and the test files that load them, directly or through other files, and runs them with **Run tests of changed files**. The full validation report stays as it was.
  - CIMP runs single files with Jest, Vitest, Mocha or the Node.js test runner, whichever the package's `test` script names or has installed. Tests run on the target Node.js version only.
  - After Auto-fix and in **Review Claude's Changes**, a **Test Changed Files** button runs them right away. The command is also in the Command Palette as **CIMP: Run Tests of Changed Files**, and in **Validate Project** as an optional check.
  - Failing test files go to Claude: the task list gets a **Failing tests** section. Before it prints DONE, Claude's check runs those tests again, together with the tests of every file Claude changed. It prints a `TEST FAILED` line with the command that shows why, until they pass.

### Improved

- **Easier to read dashboard.** The Compatibility section is a card tinted by the overall risk, with a risk pill next to its title, and each of its boxes has a color of its own. The progress steps are colored cards: green when done, red when validation failed, and the next step highlighted with a **Next** tag.
- **Test notifications at the top.** The prompts after Auto-fix and in **Review Claude's Changes**, and the results of the tests of changed files, open as dialogs at the top of the window instead of in the corner.
- When the target runtime is not installed, the **Tests of changed files** section says which version to install and no longer shows a check that could not run as the last run.

### Fixed

- Project tools no longer inherit `NODE_TEST_CONTEXT`, which made the Node.js test runner skip every test and report a pass when CIMP itself was started from a test run.

## 0.17.9 (2026-12-06)

### New

- **Mark entries as reviewed.** Entries marked "Needs your review" can now be closed once you have read them:
  - **Mark N as reviewed** under the Claude button closes every open review entry of the current stage at once, after a confirmation that lists them.
  - **Reviewed** on each entry closes only that one, without asking.
  - A closed entry shows **Reviewed by you** and an **Open again** button. Opening it again brings Claude's earlier answer back.
  - Reviewed entries no longer go to Claude, in the bulk list or one by one.
  - Reviews are kept in the team folder as `reviewed-<from>-to-<to>.md`, next to Claude's task lists, so the whole team sees the same decisions. Unlike Claude's answers, they stay closed when the code changes.

### Improved

- **Later stages are explained.** In a plan with several stages, the work for Claude covers only the current stage. When nothing is left there, the Changes section no longer just says "Nothing is left for Claude". It says how many changes wait for a later stage, and offers **Continue from the new version** or **Switch to the direct plan**.
