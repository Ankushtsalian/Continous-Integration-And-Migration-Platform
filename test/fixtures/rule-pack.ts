// A rule pack in TypeScript. CIMP reads it as data.
const id = "acme";

export default {
  schemaVersion: 1,
  kind: "rule-pack",
  technology: "nodejs",
  id: `${id}-rules`,
  title: "Acme rules",
  retrievedOn: "2026-12-04",
  sources: ["test"],
  coverage: { area: "Acme libraries", fromLine: "14", toLine: "26", completeness: "complete", note: "test" },
  defaults: { confidence: "high", rollback: "Restore the old version." },
  rules: [
    {
      id: id + "-client",
      title: "The old client fails on Node.js 20",
      description: "The old client fails.",
      category: "behavior",
      effectiveIn: ["20.0.0"],
      severity: "breaking",
      risk: "high",
      detection: { kind: "manual", target: "Uses of the old client" },
      transformation: { kind: "manual", guidance: "Use the new client." },
      validation: ["Place an order."],
      references: ["https://handbook.acme.example/node-20"],
    },
  ],
} as const;
