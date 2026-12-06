/** Written next to the task list, and read only when there is something to write down. */
export const LESSON_GUIDE = `# How to write down a fix for CIMP

\`learned.json\`, next to this file, is a list. Add to it, and keep what is there. CIMP shares it with the whole team, so write general code: no names, values or secrets of this project.

Choose the first form that works.

1. A fix that CIMP can repeat by itself. CIMP runs it on \`before\` and expects exactly \`after\`:

\`\`\`json
{
  "rule": "DEP0000-removed",
  "solution": "Use crypto.randomBytes, which returns the same.",
  "match": { "kind": "member", "module": "crypto", "names": ["oldBytes"], "use": "call" },
  "fix": { "action": { "kind": "rename", "to": "randomBytes" }, "availableSince": ["0.5.8"] },
  "before": "const crypto = require('crypto');\\ncrypto.oldBytes(8);",
  "after": "const crypto = require('crypto');\\ncrypto.randomBytes(8);"
}
\`\`\`

2. A fix that needs several lines: the same with a helper function. CIMP replaces the API by the function in every use, and adds the function at the end of the file. \`use\` must be \`any\`, without \`when\`.

\`\`\`json
"fix": { "action": { "kind": "helper", "code": "function oldBytesCompat(size) {\\n  return require('crypto').randomBytes(size);\\n}" }, "availableSince": ["0.5.8"] },
"before": "const crypto = require('crypto');\\ncrypto.oldBytes(8);\\n",
"after": "const crypto = require('crypto');\\noldBytesCompat(8);\\n\\nfunction oldBytesCompat(size) {\\n  return require('crypto').randomBytes(size);\\n}\\n"
\`\`\`

   The function takes the same arguments and returns the same as the old API, in general and not only for this project. It is one plain JavaScript function declaration with an unusual name. Two APIs need two lessons. It loads modules of Node.js with \`require\` inside the function, also for files with \`import\`.
3. Code that CIMP can find, but not change: form 1 without \`fix\`. Add \`"complete": true\` only if finding nothing proves that a project is not affected. Then nobody has to search for it again, so write this for tasks from "To search for" too, if one match decides them.
4. Only \`rule\` and \`solution\`, at most 800 characters, if every place needs a different fix. Someone has to do that work again in each project.
5. \`{ "rule": "...", "skip": "why" }\`, if there is nothing to reuse or another lesson covers it.

Every fix needs evidence. Besides \`before\` and \`after\`, add \`"unchanged"\`: a list of up to 5 pieces of similar code that the fix must leave alone, such as a method with the same name on another object. CIMP also makes its own variants of \`before\`, in which the API is a file of the project, a local variable or a comment, and refuses a fix that changes any of them.

\`rule\` is the id of the task. \`availableSince\` has the first releases with the replacement, one for each release line. Do not guess them.

## match

- \`{ "kind": "member", "module", "names", "use", "when" }\`: a member of a module in every form of import. \`module\` is \`global\` for globals. \`use\` is \`any\`, \`call\`, or \`invoke\` (with or without \`new\`).
- \`when\` limits calls: \`minArguments\`, \`maxArguments\`, and for one \`argument\` (from 0) \`kinds\` (string, number, array, object, function, unknown), \`values\`, \`property\`, \`propertyValues\`.
- \`{ "kind": "module", "names" }\`: an import.
- \`{ "kind": "property", "names" }\` and \`{ "kind": "string", "values" }\`: any object, any text. Use them only for unusual names.

## fix.action

- \`{ "kind": "rename", "to" }\`: another member of the same module. Optional \`dropNew\`, \`addOption: { argument, property, value }\`.
- \`{ "kind": "call", "to", "minArguments", "maxArguments" }\`: a global function with the same arguments.
- \`{ "kind": "expression", "template" }\`: replaces the call, as in \`typeof $1 === 'string'\`.
- \`{ "kind": "arguments" }\` with \`rename\`, \`insert: { argument, value }\`, \`set: { argument, property, value }\` or \`wrap: { argument, template }\`.
- \`{ "kind": "value", "to" }\`, \`{ "kind": "module", "to" }\`, \`{ "kind": "add-new" }\`, \`{ "kind": "remove-call" }\`.

Values are literals such as \`true\`, \`10\` or \`'text'\`. If a fix does not work after 3 attempts, use form 4.
`;
