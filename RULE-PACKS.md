# Write your own rule packs

CIMP contains rules about Node.js itself. You can add rules about your own libraries, base images or conventions. A rule pack is one local file. CIMP treats its rules like the built-in ones: they appear in the plan, in the dashboard and in the reports, and you review every change that they propose.

There are two kinds of packs:

- A **rule pack** says what changes in which Node.js release, and what to do.
- A **source rule pack** says how to find such a change in code. It can also replace code. Use it if your rules have `"kind": "source-code"`.

## Import a pack

1. Run **CIMP: Import Rule Packs**, or use the button in the dashboard.
2. Select one or more files. If packs refer to each other, select them together.
3. CIMP checks the files and shows what it found. Select **Import**.

The rules are active in every project. CIMP keeps its own copy, so import the file again after you edit it. An import with the same pack id replaces the earlier one. To remove a pack, run **CIMP: Remove Rule Pack**.

A pack is accepted completely or not at all. The message names the rule or the line with the problem.

## A rule pack

```json
{
  "schemaVersion": 1,
  "kind": "rule-pack",
  "technology": "nodejs",
  "id": "acme-runtime",
  "title": "Acme rules for Node.js upgrades",
  "retrievedOn": "2026-12-04",
  "sources": ["Acme platform handbook"],
  "coverage": {
    "area": "Acme libraries",
    "fromLine": "14",
    "toLine": "26",
    "completeness": "curated",
    "note": "Covers the libraries of the platform team."
  },
  "defaults": {
    "confidence": "high",
    "rollback": "Restore the previous version of the library."
  },
  "rules": [
    {
      "id": "acme-old-client",
      "title": "The old Acme client does not work on Node.js 20",
      "description": "The client uses an API that Node.js 20 changed.",
      "category": "behavior",
      "effectiveIn": ["20.0.0"],
      "severity": "breaking",
      "risk": "high",
      "detection": { "kind": "source-code", "target": "Imports of @acme/old-client" },
      "transformation": { "kind": "manual", "guidance": "Use @acme/client." },
      "validation": ["Place a test order."],
      "references": ["https://handbook.acme.example/node-20"]
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `defaults` | Values for every rule that does not set them itself |
| `effectiveIn` | Exact releases that first have the change, one for each release line. A rule applies if the target has the change and the source does not |
| `until` | Optional. Releases that took the change back |
| `category` | `removed-api`, `deprecated-api`, `behavior`, `default`, `cli-flag`, `module-system`, `crypto`, `native`, `platform` or `toolchain` |
| `severity` | `breaking`, `warning` or `info` |
| `confidence`, `risk` | `high`, `medium` or `low` |
| `requires`, `supersedes`, `conflictsWith` | Optional. Ids of other rules, also built-in ones |

`detection` says how CIMP decides whether a project is affected:

| Kind | Other fields | Finds |
| --- | --- | --- |
| `dependency` | `package`, `versions` | An installed package in a version range |
| `runtime-flag` | `flags` | Node.js options in scripts and Dockerfiles |
| `project-file` | `names` | Lockfiles and tool configuration files with these names |
| `tool` | `name` | A development tool that CIMP recognizes |
| `native-addon` | none | Native addons |
| `old-npm-lockfile` | none | Lockfiles that npm 6 or older wrote |
| `source-code` | `target` | What a source rule finds. Without one, the result is "Not checked" |
| `manual` | `target` | Nothing. A person has to check `target` |

## A source rule pack

Packs can also be JavaScript or TypeScript files. **CIMP reads them as data and never runs them.** They can contain literal values, constants of the same file, spreads and joined text. They cannot contain functions or imports of other values.

```ts
const guidance = "Use @acme/client. The options have the same names.";

export default {
  schemaVersion: 1,
  kind: "source-rule-pack",
  technology: "nodejs",
  id: "acme-runtime-code",
  title: "Code that uses old Acme libraries",
  rules: [
    {
      id: "acme-old-client-import",
      title: "Imports the old Acme client",
      appliesTo: ["acme-old-client"],
      guidance,
      patterns: [{ match: { kind: "module", names: ["@acme/old-client"] } }],
    },
  ],
};
```

`appliesTo` names the rules that this code is evidence for. A deprecation code such as `DEP0005` stands for all rules of that deprecation.

| Match | Finds |
| --- | --- |
| `{ kind: "member", module, names, use }` | A member of a module, in every form of import. `use` is `any`, `call` or `invoke` (with or without `new`). `module: "global"` means global variables |
| `{ kind: "module", names }` | An import of a module |
| `{ kind: "property", names }` | A property with this name on any object. Always only a possible match |
| `{ kind: "string", values }` | A text with exactly this value. Always only a possible match |

Set `complete: false` on a source rule if finding nothing does not mean that the project is not affected. Set `certainty: "possible"` on a pattern if a person has to look at each place.

A pattern can describe an automatic replacement with `fix`: an `action`, `risk`, `confidence`, `availableSince` (the first releases that have the replacement) and an optional `note`. A fix for a possible match must be high risk.

| Action | Does |
| --- | --- |
| `{ kind: "rename", to }` | Uses another name. `dropNew` removes `new`, `addOption` adds an option |
| `{ kind: "call", to, minArguments, maxArguments }` | Calls a global function with the same arguments |
| `{ kind: "expression", template }` | Replaces the call. `$1` is the first argument |
| `{ kind: "arguments", wrap, insert, set, rename }` | Changes the arguments of the call |
| `{ kind: "value", to }`, `{ kind: "getter", to }` | Reads another value, or calls a method instead of reading a property |
| `{ kind: "absence", to }` | Replaces a check such as `!value` |
| `{ kind: "module", to }` | Loads another module |
| `{ kind: "helper", code }` | Uses a function with the same arguments, and adds its `code` to the file. Needs a `member` match with `use: "any"`. Not for TypeScript files |
| `{ kind: "add-new" }`, `{ kind: "remove-call" }` | Adds `new`, or removes a call without effect |

A source rule pack can also have `solutions`, a list of `{ appliesTo, text }`. The dashboard, the migration plan and the task lists for Claude show the text with the rule as a known solution. The bundled pack `deprecations.json` has one for every deprecation that no rule can change safely. CIMP creates such packs itself from fixes that Claude found. Their ids start with `learned/`.

The built-in packs in `migration-rules/node/source-rules` have an example of each.

## Share rules with your team

CIMP can share rule packs, and what Claude solved, through a folder that everyone in the team has. It does not matter who synchronizes the folder: OneDrive, SharePoint, a network drive, or a Git repository only for rules. Your project does not change.

Set it up once:

1. Create a folder in a SharePoint or Teams library. Give edit permission to those who share rules, and view permission to the others.
2. Everyone opens the folder in SharePoint and selects **Sync** or **Add shortcut to OneDrive**.
3. In the File Explorer, right-click the folder and select **Always keep on this device**.
4. In VS Code, run **CIMP: Select Team Rules Folder**. The setting `cimp.teamRulesFolder` belongs to your computer, because the path is different for everyone.

Then CIMP keeps your rule packs and the folder the same, in both directions, without asking:

- **When:** at the start, when you analyze a project, a few seconds after a file in the folder or one of your rule packs changes, and every 5 minutes. **CIMP: Share Rules with Team** and **CIMP: Get Team Rules** do it at once and say what changed.
- **New or changed on one side:** it goes to the other side. If both sides changed the same pack since they were last the same, the newer change wins.
- **Removed on one side:** it is removed on the other side too, unless the other side changed it since. Then that change wins and comes back.
- **Everything you import is shared.** Everyone who can open the folder can read it, so import no rules with secrets or private names.
- Every pack from the folder is checked like an imported one, and learned fixes are tested on their example again. A pack that fails is left out, and CIMP says why.

Good to know:

- Each rule pack is one JSON file. You can also import it with **CIMP: Import Rule Packs**.
- CIMP keeps its own copy, so the rules work without the folder.
- An empty or partly synchronized folder never removes your rules.
- If two people save the same rule at the same time, OneDrive can keep two files. CIMP keeps the newer one and replaces both with it.
- While CIMP changes your files, it only updates the folder. It takes the team's changes over afterwards.
- A rule that you took over from the team is not replaced by a later answer of Claude. Remove it first if you want your own.
- Fixes that Claude wrote down during a handover are put into the folder by themselves, as soon as CIMP saved them. The task lists for Claude are kept there too, in `projects`, one folder for each project.
- Everyone with edit permission can share rules. CIMP tests learned fixes on their example again, but only you can decide whether a rule is right.
