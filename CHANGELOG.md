# Changelog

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
