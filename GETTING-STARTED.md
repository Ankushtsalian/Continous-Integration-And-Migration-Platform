# Getting started with CIMP

This guide assumes no experience with VS Code extensions.

**What to expect:** this version finds out which Node.js version your project uses and lets you choose the version you want to move to. It then creates a migration plan, finds code that the upgrade affects, and proposes changes for you to review. It does not write to your files yet: you make the changes yourself.

## 1. Install

You need VS Code 1.90 or later and the file `cimp-0.4.0.vsix`.

1. Open the **Extensions** view (`Ctrl+Shift+X`).
2. Open the **...** menu at the top and choose **Install from VSIX...**.
3. Select `cimp-0.4.0.vsix`, and reload VS Code if it asks.

## 2. Analyze your project

1. Choose **File > Open Folder...** and open your Node.js project.
2. If VS Code asks whether you trust the folder, accept only if you do. CIMP does not read untrusted folders.
3. Select the **CIMP** icon in the Activity Bar on the left.
4. Select **Analyze Workspace**.

## 3. Check the source version

The first line of the CIMP view shows the version your project uses now.

| You see | Meaning | What to do |
| --- | --- | --- |
| `Source: Node.js 14.21.3`, high confidence | Several files agree | Nothing |
| `Source: Node.js 18`, medium or low confidence | Little evidence, or some could not be read | Check **Version evidence** |
| `Source: not determined`, conflicting declarations | Files name different versions | Read **Conflicts**, then set the version |
| `Source: not determined`, only a range is declared | For example `>=16` | Set the version |

To set the version yourself, select the pencil icon on the **Source** line. Selecting an item under **Version evidence** opens the file it came from.

## 4. Choose a target version

1. Select the **Target** line, or run **CIMP: Select Target Node.js Version** from the Command Palette (`Ctrl+Shift+P`).
2. Pick a release from the list, or type any version, such as `22.15.0`.

CIMP then shows whether that version is still supported, whether it is installed on your machine, and how many release lines you would cross. You can change the target at any time without another scan.

## 5. Read the migration plan

Once the source and target are set, a **Plan** line appears. Select **Open the full plan** below it.

1. Start with **Found in this project**. These changes apply to you.
2. Answer **Needs your review**.
3. Work through **Code to change by hand**. Each entry names the file, the line and what to do.
4. Look at **Not checked**, breaking changes first. CIMP could not check your code for these, so search for each name in your project (`Ctrl+Shift+F`).
5. Make the **Configuration changes**, then run the checks under **Validation** with the new Node.js version.

**Direct or sequential?** Direct upgrades in one step. Sequential stops at each long-term support release, which means more testing but makes failures easier to trace. Run **CIMP: Compare Direct and Sequential Plans** to see both, and **CIMP: Select Migration Strategy** to switch.

## 6. Review code changes

If CIMP can propose changes to your code, the view shows a **Code changes** section, grouped by file.

1. Select a change. The editor shows your code on the left and the proposal on the right.
2. Approve it with the check mark or reject it with the cross, in the view or at the top of the editor. The arrow takes a decision back.
3. Hover over a change to see whether it already works on your current Node.js version. If it does, you can make it before the upgrade.
4. Run **CIMP: Preview Approved Changes** to see everything you approved.

Approving does not edit your files in this version. Copy the proposed code from the right side, then run **CIMP: Refresh Analysis**. If you edit a file, the decisions for that file start again, because CIMP reviews the new content.

## 7. Read the discovery report

Run **CIMP: Show Discovery Report** for everything CIMP found in the project. Reports are not saved to your project.

## If something goes wrong

- **The CIMP icon is missing:** check that the extension is enabled, then run **Developer: Reload Window**.
- **A command is missing:** the version and report commands appear only after an analysis, and the plan commands only when there is a plan.
- **The plan is not available:** the **Plan** line says why, for example because the source version is not set.
- **The version looks wrong:** open **Version evidence**. Hover over an item to see whether it was used, and why not.
- **Anything else:** run **CIMP: Show Output** to see the log.
