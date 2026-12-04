import prices from "../data/prices.json" assert { type: "json" };

const table: Record<string, number> = prices;

export function total(names: readonly string[]): number {
  return names.reduce((sum, name) => sum + (table[name] ?? 0), 0);
}
