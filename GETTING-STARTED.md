# Getting started with CIMP

This guide assumes no experience with VS Code extensions.

**What to expect:** this version finds out which Node.js version your project uses and lets you choose the version you want to move to. It does not yet plan the migration or change your code.

## 1. Install

You need VS Code 1.90 or later and the file `cimp-0.2.0.vsix`.

1. Open the **Extensions** view (`Ctrl+Shift+X`).
2. Open the **...** menu at the top and choose **Install from VSIX...**.
3. Select `cimp-0.2.0.vsix`, and reload VS Code if it asks.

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

## 5. Read the full report

Run **CIMP: Show Discovery Report**. The report is not saved to your project.

## If something goes wrong

- **The CIMP icon is missing:** check that the extension is enabled, then run **Developer: Reload Window**.
- **A command is missing:** the version and report commands appear only after an analysis.
- **The version looks wrong:** open **Version evidence**. Hover over an item to see whether it was used, and why not.
- **Anything else:** run **CIMP: Show Output** to see the log.
