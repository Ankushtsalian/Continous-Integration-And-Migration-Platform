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

## Three rules that every pack meets

CIMP holds the built-in rules and yours to the same three principles, and checks them when it reads a pack:

1. **A rule says what changed, why and when.** A rule needs a `title`, a `description`, the releases in `effectiveIn`, and `references`. A source rule points with `appliesTo` to such a rule, and a fix says with `availableSince` since when its replacement exists.
2. **A fix understands the code, not the text.** CIMP parses the code and follows each name back to its module, through imports, aliases, destructuring and across files. A name that the code declares itself is not the Node.js API. Matches by text alone (`property`, `string`) are only ever possible matches, and their fixes are high risk.
3. **Every automatic fix has evidence.** See [Evidence for a fix](#evidence-for-a-fix).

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
| `node-command` | `commands` | Commands of `node` itself, such as `debug` in `node debug app.js`, in scripts and Dockerfiles |
| `package-exports` | `check: "folder-mapping"` | Keys of `exports` and `imports` in the analyzed package.json files that end with `/` |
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
| `{ kind: "member", module, names, use }` | A member of a module, in every form of import. `use` is `any`, `call`, `invoke` (with or without `new`) or `assign` (`api = value`; its `when` can only have `kinds` and `values`, which look at the value, and it has no `fix`). `module: "global"` means global variables |
| `{ kind: "module", names }` | An import of a module |
| `{ kind: "property", names }` | A property with this name on any object. Always only a possible match |
| `{ kind: "string", values }` | A text with exactly this value. Always only a possible match |
| `{ kind: "folder-import" }` | An import of a folder of a package, such as `pkg/lib/` or `#internal/` |

Set `complete: false` on a source rule if finding nothing does not mean that the project is not affected. A complete rule is worth the effort: without it, the change stays "Not checked" and Claude has to search the whole project for it. A pattern with `certainty: "possible"` for values that CIMP cannot judge, such as `kinds: ["unknown"]`, often makes a rule complete. Set `certainty: "possible"` on a pattern if a person has to look at each place.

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

### Evidence for a fix

CIMP does not take a fix on trust. A source rule with a `fix` needs `examples`, a list of `{ before, after }`. It can also have `unchanged`, a list of similar pieces of code that it must leave alone:

```js
module.exports = {
  schemaVersion: 1,
  kind: "source-rule-pack",
  technology: "nodejs",
  id: "team-crypto-fixes",
  title: "Crypto fixes of our team",
  rules: [
    {
      id: "team-pseudo-random-bytes",
      title: "Uses crypto.pseudoRandomBytes",
      appliesTo: ["DEP0115"],
      guidance: "Use crypto.randomBytes.",
      patterns: [
        {
          match: { kind: "member", module: "crypto", names: ["pseudoRandomBytes"], use: "call" },
          fix: { action: { kind: "rename", to: "randomBytes" }, risk: "low", confidence: "high", availableSince: ["0.5.8"] },
        },
      ],
      examples: [
        {
          before: "const crypto = require('crypto');\ncrypto.pseudoRandomBytes(8);\n",
          after: "const crypto = require('crypto');\ncrypto.randomBytes(8);\n",
        },
      ],
      unchanged: ["const tools = require('./tools');\ntools.pseudoRandomBytes(8);\n"],
    },
  ],
};
```

Save it as `team-crypto-fixes.js` and import it to see the evidence in the confirmation. Remove `examples` and import it again: CIMP refuses it.

When you import the pack, CIMP refuses it if any of these is not true:

| Check | Proves |
| --- | --- |
| Each example | The fix finds `before`, gives exactly `after`, and changes nothing in `after` |
| Each fix | At least one example uses it. A rule with three fixes needs examples for all three |
| `unchanged` | The fix changes none of it |
| Context checks | CIMP makes variants of each `before` itself: the module becomes a file of the project, a global becomes a local variable (also `globalThis.name`), and the code goes into a comment. The fix must change none of them, because there the text is no longer the API of Node.js |

The confirmation before the import says how many examples and context checks the fixes passed. Fixes that Claude found go through the same checks. A pack that CIMP stored earlier and that has a fix without examples is no longer loaded. CIMP says why, and you can import it again with examples.

A source rule pack can also have `solutions`, a list of `{ appliesTo, text }`. The dashboard, the migration plan and the task lists for Claude show the text with the rule as a known solution. The bundled pack `deprecations.json` has one for every deprecation that no rule can change safely. CIMP creates such packs itself from fixes that Claude found. Their ids start with `learned/`.

The built-in packs in `migration-rules/node/source-rules` have an example of each.

## Share rules with your team

CIMP can share rule packs, and what Claude solved, through a folder that everyone in the team has. It does not matter who synchronizes the folder: OneDrive, SharePoint, a network drive, or a Git repository only for rules. Your project does not change.

Set it up once:

1. Create a folder in a SharePoint or Teams library. Give edit permission to those who share rules, and view permission to the others.
2. Everyone opens the folder in SharePoint and selects **Sync** or **Add shortcut to OneDrive**.
3. In the File Explorer, right-click the folder and select **Always keep on this device**.
4. In VS Code, run **CIMP: Select Team Rules Folder** and choose one of two ways:
   - **A folder in my OneDrive:** CIMP lists the OneDrive folders and synchronized libraries of this computer and opens the folder dialog there.
   - **A OneDrive or SharePoint link:** paste the link of the folder, as the browser shows it or as **Copy link** gives it. CIMP finds where OneDrive keeps that folder on this computer. If OneDrive does not synchronize it yet, CIMP opens the link in the browser so that you can choose **Sync** or **Add shortcut to My files**, and then finds it again. A sharing link (`/:f:/s/...`) does not name the folder, so CIMP finds it only as a shortcut with the same name; otherwise select it yourself.

   Either way CIMP uses the synchronized folder on your computer and opens no connection itself. The setting `cimp.teamRulesFolder` belongs to your computer, because the path is different for everyone.

The team folder is the source of truth. Rules come **in** by themselves; your own go **out** only when you share them:

- **Incoming, by itself:** at the start, when you analyze a project, a few seconds after a file in the folder changes, when you come back to VS Code, and every 5 minutes. A pack that is new or changed in the folder comes to you, even if you changed it too. A pack removed from the folder is removed here, unless you changed it since. **CIMP: Get Team Rules Now** does it at once. The dashboard shows when it last ran and whether it failed.
- **Outgoing, only with Share:** what you import, change or remove, and what Claude solved, stays on your computer until you choose **Share with team** in the dashboard or run **CIMP: Share Rules with Team**. The dashboard counts what waits. Sharing does both directions: if both sides changed the same pack since they were last the same, the newer change wins.
- **Everything you share can be read by everyone who can open the folder,** so share no rules with secrets or private names.
- Every pack from the folder is checked like an imported one, and learned fixes are tested on their example again. A pack that fails is left out, and CIMP says why.

Good to know:

- Each rule pack is one JSON file. You can also import it with **CIMP: Import Rule Packs**.
- CIMP keeps its own copy, so the rules work without the folder.
- An empty or partly synchronized folder never removes your rules.
- If two people save the same rule at the same time, OneDrive can keep two files. CIMP keeps the newer one and replaces both with it.
- While CIMP changes your files, it does not take rules over. It does so afterwards.
- A rule that you took over from the team is not replaced by a later answer of Claude. Remove it first if you want your own.
- Fixes that Claude wrote down during a handover are saved on your computer and used by Auto-fix at once. They go into the folder when you share. The task lists for Claude are kept in the folder, in `projects`, one folder for each project.
- Everyone with edit permission can share rules. CIMP tests learned fixes on their example again, but only you can decide whether a rule is right.
