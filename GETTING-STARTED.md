# How to use CIMP, step by step

CIMP moves a Node.js project from its current Node.js version to the version you choose. It finds what breaks, proposes changes, and can undo them.

**Your files change only when you select Auto-fix, Apply or Roll back and confirm.** Everything before that is safe to try.

- [Part 1: Install](#part-1-install)
- [Part 2: Practice on a small project](#part-2-practice-on-a-small-project) (about 10 minutes)
- [Part 3: Migrate your own project](#part-3-migrate-your-own-project)
- [Part 4: Undo a migration](#part-4-undo-a-migration)
- [Part 5: Work in the side bar](#part-5-work-in-the-side-bar)
- [If something goes wrong](#if-something-goes-wrong)

## Part 1: Install

You need VS Code 1.90 or later and the file `cimp-<version>.vsix`, for example `cimp-0.18.0.vsix`.

1. In VS Code, open the **Extensions** view (`Ctrl+Shift+X`).
2. Select the **...** menu at the top of that view, then **Install from VSIX...**.
3. Choose the `.vsix` file.
4. If VS Code asks you to reload, do it.

You now see a **CIMP** icon in the bar on the far left.

**To run any CIMP command:** press `Ctrl+Shift+P`, type `CIMP`, and choose it from the list.

## Part 2: Practice on a small project

The CIMP source folder contains a small Node.js 14 project that does not work on Node.js 24. You will fix it and then undo the fix. To see the tests run, you need Node.js 24 on your machine.

### Step 1: Copy and open the project

1. Copy the folder `test/fixtures/end-to-end/commonjs-service/before` to another place, for example your desktop. Work only on the copy.
2. In VS Code, choose **File > Open Folder...** and select the copy.
3. VS Code asks whether you trust the authors. Select **Yes**. CIMP does not read folders you do not trust.

### Step 2: Analyze it

1. Press `Ctrl+Shift+P` and run **CIMP: Open Dashboard**.
2. Select **Analyze workspace**.

**You see:** `invoice-service`, and **Source: Node.js 14.21.3, detected, high confidence**.

### Step 3: Choose the target

1. Type `24` in the **Target** box.
2. Select **Set target**.

**You see:** risk **Medium**, a chart of the changes in each Node.js release, and **6** automatic changes.

### Step 4: See it fail first

1. Scroll down to **Validation** and select **Validate project**.
2. Leave **Tests** checked and select **OK**.

**You see:** **Tests: Failed**. The code uses functions that Node.js 24 no longer has.

### Step 5: Review the changes

1. Scroll up to **Proposed changes (6)** and open `src/invoice.js`.
2. Select **Preview** on a line. Your code is on the left, the proposal is on the right.
3. Go back to the **CIMP Dashboard** tab.

No file has changed yet.

### Step 6: Apply them

1. Select **Auto-fix all (6)**.
2. Read the list of files and select **Fix Now**.

**You see:** a message that CIMP changed 4 files, with the buttons **Test Changed Files**, **Validate Project** and **Roll Back**.

### Step 7: Check the result

1. Select **Test Changed Files**. CIMP runs only the test files that load the 4 changed files.

   **You see:** the section **Tests of changed files** in the dashboard, with the changed files, their tests and the result.

2. Select **Validate again** under **Validation**, then **OK**.

**You see:** **Tests: Passed**.

### Step 8: Finish the part that CIMP leaves to you

1. Under **Migration plan**, select **Open the full plan** and find **Configuration changes**.
2. It says that `engines.node` in `package.json` is still `>=14 <15`. CIMP does not change such ranges, because only you know whether older versions stay supported.
3. Open `package.json`, change the range to `>=24`, and save.

### Step 9: Undo it

1. In the dashboard, open the entry under **Migration history**.
2. Select **Roll back**, then confirm with **Roll Back**.

**You see:** the 4 files are as they were. Your own edit in `package.json` stays, because CIMP undoes only its own changes.

## Part 3: Migrate your own project

### Step 1: Prepare

1. Commit your work if you use Git. CIMP has its own undo, but a commit also covers the changes you make by hand.
2. Install the target Node.js version yourself. CIMP never installs anything. Without it you can still plan and apply, but not test.
3. Open the project folder in VS Code. If it holds several packages, such as `backend` and `frontend`, open the folder above them. CIMP analyzes them together.

### Step 2: Analyze and check the source version

Run **CIMP: Open Dashboard**, select **Analyze workspace**, and look at **Source**.

| You see | What to do |
| --- | --- |
| A version with high confidence | Nothing |
| A version with medium or low confidence | Check **Version evidence** further down |
| **Not known** | Your files disagree or give only a range. Select **Change** and enter the version you use today |

### Step 3: Choose target, strategy and scope

1. Enter any version as the target, such as `24` or `22.15.0`. You can change it at any time.
2. Choose a strategy:
   - **Direct** goes there in one step. Use it for small projects or short distances.
   - **Sequential** stops at each long-term support release. It takes more testing, but shows which release causes a problem. A change whose new code does not work at the next stop yet has no **Auto-fix** button. Finish the stage first, or select **Direct**.
3. Leave all three **Scope** buttons on, unless you want to look at only one area.

### Step 4: Read what breaks

Go through the **Changes** list from top to bottom. Select an entry to see the affected lines and what to do.

| Mark | Meaning | What to do |
| --- | --- | --- |
| Found in this project | It affects you | Fix it, or let CIMP propose a change |
| Needs your review | CIMP cannot decide | Read it and decide |
| Not checked | CIMP has no check for this. These entries are in a closed group at the end of the list | Usually nothing. If a name looks familiar, search your project for it (`Ctrl+Shift+F`) |
| No use found | CIMP looked and found nothing | Usually nothing. Installed packages are not covered |

Entries with an **Auto-fix** button can be fixed with one click. **Auto-fix all** above the list fixes everything at once, whatever the risk. Entries marked **npm** have a button that types the right npm command into a terminal. You press Enter to start it. Entries marked **By hand** are work for you, because no safe automatic change exists. **Nothing to update in files** is about your servers or computers, not your code.

You can also update code while you look at it, as with IntelliSense:

1. Open a JavaScript or TypeScript file. CIMP underlines outdated Node.js code, also while you type. Hover over it to see why.
2. Click the light bulb, or press `Ctrl+.`.
3. Choose **CIMP: Replace ...** for one place, or **CIMP: Update all ... in this file**.
4. Check the result and save the file. `Ctrl+Z` takes it back.
5. Select **Refresh analysis** in the dashboard.

To update code on every save, add this to your VS Code settings. It leaves out high-risk changes:

```json
"editor.codeActionsOnSave": { "source.fixAll.cimp": "explicit" }
```

#### Look at one file or folder

1. Right-click a file or folder in the Explorer and select **Scan File or Folder**. Or type its path under **Scan a file or folder** in the dashboard, such as `src/auth.js`, `src` or a full path.
2. If you have not set a target yet, choose one.
3. The lists of changes now show only that path. **Auto-fix** and **Fix ... open issues with Claude** cover only that path too. Claude then gets only the places that CIMP found there. Changes that CIMP has no check for are in the list for the whole project.
4. Select **Show the whole project** to see everything again.

CIMP reads the saved files. Save your edits and select **Scan again** to update the list. The path must be in the folder that is open in VS Code. CIMP still analyzes the whole project, because other files can decide what one file needs.

#### Read the full plan

Select **Open the full plan**. Two lists there are work for you: **Code to change by hand**, and the **Configuration changes** that CIMP does not propose itself.

#### Let Claude Code fix the rest

You need Claude Code, as a VS Code extension or in the terminal, and a team folder (**CIMP: Select Team Rules Folder**, see [RULE-PACKS.md](RULE-PACKS.md)). CIMP asks for it the first time.

1. Use **Auto-fix all** first. It is free and needs no Claude. If you forget it, CIMP offers it before it hands over the rest.
2. Select **Fix ... open issues with Claude** above the list. It covers every entry marked **By hand**, also under **Not checked by CIMP**, and what needs your review. With the strategy **Sequential**, it covers the current stage. Or select **Claude** next to one finding. In the editor, the light bulb has it too.
3. The first time, CIMP explains what happens. Select **Continue**.
4. Claude Code opens with a short prompt. If VS Code asks whether to open the link, allow it. Press **Enter** to start.
5. Claude works through the list, and checks itself with `node ".../check.cjs"` in the team folder until it prints `DONE`. The list is outside your project, so allow Claude to use that folder and that command when it asks.
6. Select **Review Claude's changes** in the dashboard. CIMP saved your files before the handover, so it shows every difference, and you can **Test Changed Files**, **Validate Project**, **Keep Changes** or **Roll Back**. Until you decide, your own edits count as part of it.
7. CIMP saves the fixes that Claude wrote down, puts them into the team folder for everyone, and says so. If the dashboard has the button **Save ... fixes from Claude**, select it: those fixes came from somewhere else, so CIMP asks first.
8. Validate the project.

Claude sends the code it reads to Anthropic and uses your Claude plan. CIMP itself stays offline. The list and Claude's answers are in `projects/<project>-<id>` of the team folder, and not in your project. Everyone who can open the team folder can read them: they name files and lines, but contain no code. If you delete that folder, Claude starts from the beginning.

CIMP remembers the work, so that you do not pay for it twice:

- **Fixes** become rules, but only with evidence. CIMP runs each fix on Claude's `before` example and expects exactly `after`. It also makes its own variants in which the same code is not the Node.js API (a file of the project, a local variable, a comment), and refuses a fix that changes them. **Auto-fix** then does them in every project, without Claude. If a fix needs several lines, CIMP adds a small function to the file. Learned fixes count as high risk, so the question before Auto-fix names them. After one passed the tests in 3 migrations, it counts as medium risk in files that your tests load.
- **Fixes that differ in each place** become a short description, which the next task list contains as "Known solution". CIMP cannot test these.
- **Answers** such as "not used" are kept for this project. If files change, Claude looks only at those files. The dashboard shows **Answered by Claude** or **For you to decide**.

**Learned from Claude** under **Rule packs** lists everything that is saved. To forget one, run **CIMP: Remove Rule Pack**.

If tests fail after **Auto-fix**, the next task list for Claude has a section **Failing tests**. Before Claude's check prints `DONE`, it runs those tests again, together with the tests of every file that Claude changed, and prints a `TEST FAILED` line with the command that shows why.

#### Close entries that you have reviewed

Entries marked **Needs your review** stay open until you close them:

1. Read the entry, then select **Reviewed** on it. Or select **Mark N as reviewed** under the Claude button, check the list, and confirm. That closes all open review entries of the current stage.
2. A closed entry shows **Reviewed by you**. It no longer goes to Claude.
3. Select **Open again** if you change your mind. Claude's earlier answer comes back.

Reviews are kept in the team folder, next to Claude's task lists, so your team sees the same decisions. They stay closed when the code changes.

### Step 5: Review and approve

If you used **Auto-fix**, skip to step 7. Use steps 5 and 6 to decide about each change first.

1. Under **Proposed changes**, open each file and select **Preview**.
2. Select **Approve** or **Reject**. **Reset** takes a decision back.
3. High-risk changes ask for a separate confirmation.

If you edit a file, the decisions for that file start again.

### Step 6: Apply

1. Save all open files.
2. Select **Apply ... approved changes**, read the list, and confirm.

CIMP saves the original files outside your project first. It changes all files or none.

If your project has tests or a build, the question has the button **Check First**. It runs them on the old code, so that CIMP can tell you in step 8 what the changes broke, and what was broken already. **Auto-fix** has it too.

### Step 7: Reinstall your dependencies

1. Switch to the target Node.js version. In a new terminal, `node --version` must show it.
2. If the list has a **Run npm install** or **Run npm rebuild** button, select it. CIMP opens a terminal in the right folder and types the command. Press **Enter** to start it.
3. Otherwise, reinstall your packages in a terminal yourself.
4. Select **Refresh analysis** in the dashboard.

### Step 8: Validate

Select **Validate project** and choose the checks. Your build and test scripts run as they would in a terminal. If something fails that did not fail before, CIMP offers to roll back.

To check quickly, select **Run tests of changed files** in the section **Tests of changed files**, or run **CIMP: Run Tests of Changed Files**. It runs only the test files that load a changed file. **Validate Project** also offers it as a check.

| Result | Meaning |
| --- | --- |
| Passed | The check found no problem |
| Failed | Open the places listed, or select **Tool output** |
| Warning | Something may matter. Read the detail |
| Not available | **Not checked.** This is not a pass |
| Manual verification required | Only you can check it, or you did not select it |

Passed checks do not prove that everything works. Also start the application and try its main functions.

### Step 9: Continue or finish

After CIMP changed your version files, **Source** still shows the old version, marked "before the applied changes". This keeps the remaining work visible.

- **Sequential:** when a stage works, select **Continue from the new version** and repeat steps 4 to 8 for the next stage.
- **Direct:** when everything works, commit the result. You are done.

## Part 4: Undo a migration

1. In the dashboard, open the migration under **Migration history**.
2. To see what changed, select **Compare** next to a file.
3. Select **Roll back** at the top for the whole migration, or next to one file for only that file. Then confirm.

- CIMP does not overwrite a file that you edited after the migration. It tells you which files it left alone.
- After a sequential migration, undo the newest stage first.
- **Delete from history** removes the saved originals. After that, CIMP can no longer undo that migration.
- **Clear history**, at the top of Migration history, does that for all migrations at once. A migration that was interrupted, or whose changes from Claude wait for review, stays.

## Part 5: Work in the side bar

The **CIMP** icon on the left opens the same information as a list. Use it if you prefer to keep your code in view.

- Select a change to preview it. Use the check mark to approve it and the cross to reject it.
- Hover over an item to see details and its buttons.
- Select an item under **Version evidence** to open the file it came from.

You can also add rules about your own libraries, and share them and the fixes from Claude with your team. See [RULE-PACKS.md](RULE-PACKS.md).

## If something goes wrong

| Problem | Solution |
| --- | --- |
| The CIMP icon is missing | Check that the extension is enabled, then run **Developer: Reload Window** |
| A command is missing | Analyze the project first. Plan commands also need a source and a target version |
| There is no plan | The dashboard says why, for example because the source version is not set. CIMP plans upgrades only |
| "Save or revert these files first" | Save your open files and try again |
| A preview or apply is refused | The file changed since the analysis. Select **Refresh analysis** and review it again |
| Tests are "Not available" | The target Node.js version is not installed, or `package.json` has no `test` script |
| **Tests of changed files** finds no tests | No test file loads the changed files through `import` or `require`, or the project uses a runner other than Jest, Vitest, Mocha or the Node.js test runner |
| A rule pack or a fix from Claude is refused | Its fix has no example, gives other code than `after`, or changes code where the name is not the Node.js API. The message names the rule and the check. See [RULE-PACKS.md](RULE-PACKS.md#evidence-for-a-fix) |
| Changes are missing for one package | Packages in folders named like `test`, `fixtures`, `examples` or `templates` are left out. Open such a folder on its own |
| It says there is nothing to change automatically | Your code and version files already fit the target. What is left is npm work or a check that only you can do |
| Your selections are gone | They are kept only until the window is closed or reloaded. The migration history stays |
| VS Code closed while changes were applied | Analyze the project again, then select **Recover** |
| Anything else | Run **CIMP: Show Output** to see the log |
