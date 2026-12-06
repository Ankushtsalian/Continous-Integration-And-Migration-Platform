# Changelog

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
