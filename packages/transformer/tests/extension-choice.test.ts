/** Which extension a method call means where two fit: the same whether their parameters are generic or not. */
import { expect, it } from "vitest";
import { transformAll } from "./external-types-harness.js";

/** What `out` is in main.ts, and what is said of it. */
function choice(files: Record<string, string>): { out: string; said: string[] } {
  const { code, diagnostics } = transformAll(files);
  const out = code["main.ts"].match(/export const out = (.*);/)![1];
  return { out, said: diagnostics["main.ts"] };
}

it.each([
  ["generic", "<A>", "A"],
  ["not generic", "", "number"],
])("two imported ones for an array are ambiguous: %s", (_, params, type) => {
  const { said } = choice({
    "arr.ts": `export function total${params}(self: readonly ${type}[]): number { return self.length; }`,
    "iter.ts": `export function total${params}(self: Iterable<${type}>): number { return [...self].length; }`,
    "main.ts": `import * as Arr from "./arr.js";
import * as Iter from "./iter.js";
export const out = [1].total();`,
  });
  expect(said).toEqual([
    `error: Ambiguous extension method 'total' for type 'number[]'. Multiple extensions match:
  - Arr.total (from "./arr.js")
  - Iter.total (from "./iter.js")
Call the one you mean by name (Arr.total(...)), or import only one of them.`,
  ]);
});

it.each([
  ["generic", "<A>", "A"],
  ["not generic", "", "number"],
])("an imported one comes before the one of @derive: %s", (_, params, type) => {
  const equals = `equals${params}(self: { x: ${type} }, other: { x: ${type} }): boolean`;
  const { out, said } = choice({
    "eq.ts": `export function ${equals} { return self.x === other.x; }`,
    "main.ts": `import { type Eq } from "typesugar";
import { equals } from "./eq.js";
/** @derive(Eq) */ export class Pt { constructor(readonly x: number, readonly y: number) {} }
export const out = new Pt(1, 2).equals(new Pt(1, 3));
void equals;`,
  });
  expect(said).toEqual([]);
  expect(out).toBe("equals(new Pt(1, 2), new Pt(1, 3))");
});
