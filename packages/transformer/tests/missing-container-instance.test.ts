/**
 * `@derive(Eq)` on a type with a `Set`, `Map` or `Record` field: typesugar has
 * no instance for a container by itself, so TS9106 gives the declaration to
 * write, with the functions `@typesugar/std` ships for it. What it says is
 * pasted into the program here, which must then compile and work.
 */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, transformErrors, typecheck } from "./external-types-harness.js";

const PRODUCT = `/** @derive(Eq) */
export interface Size { width: number }
/** @derive(Eq) */
export interface Product {
  id: string;
  stock: Record<string, number>;
  related: Set<string>;
  sizes: Map<string, Size>;
}
`;

const VALUES = `
const product = (width: number): Product => ({
  id: "a",
  stock: { syd: 1 },
  related: new Set(["b", "c"]),
  sizes: new Map([["s", { width }]]),
});
export const same = [product(1), product(2)].map((p) => Product.Eq.equals(product(1), p));
`;

/** The code TS9106's help gives, or undefined. */
function declarationsIn(error: string): string | undefined {
  const [, help] = error.split("in a file this one imports:\n");
  return help
    ?.split("\n")
    .map((l) => l.trim())
    .filter((l) => /^(import|\/\*\* @impl)/.test(l))
    .join("\n");
}

describe("TS9106 for container fields", () => {
  it("names the declarations to write, and they work as given", () => {
    const before = transformAll({
      "main.ts": `import type { Eq } from "typesugar";\n${PRODUCT}`,
    });
    const errors = transformErrors(before)["main.ts"] ?? [];
    expect(errors).toHaveLength(1);
    const declarations = declarationsIn(errors[0]);
    expect(declarations?.split("\n")).toEqual([
      `import { eqRecord, eqNumber, eqSet, eqString, eqMap } from "@typesugar/std";`,
      `import { summon } from "typesugar";`,
      `/** @impl */ export const eqRecordStringNumber: Eq<Record<string, number>> = eqRecord(eqNumber);`,
      `/** @impl */ export const eqSetString: Eq<Set<string>> = eqSet(eqString);`,
      `/** @impl */ export const eqMapStringSize: Eq<Map<string, Size>> = eqMap(eqString, summon<Eq<Size>>());`,
    ]);

    const after = transformAll({
      "main.ts": `import type { Eq } from "typesugar";\n${PRODUCT}${declarations}\n${VALUES}`,
    });
    expect(after.diagnostics["main.ts"]).toEqual([]);
    expect(typecheck(after.code)).toEqual([]);
    expect(run(after.code, "main.ts", { "@typesugar/std": std }).same).toEqual([true, false]);
  });

  it("suggests nothing for a type no package has a function for", () => {
    const t = transformAll({
      "main.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Cache { seen: WeakMap<object, string> }
`,
    });
    const errors = transformErrors(t)["main.ts"] ?? [];
    expect(errors).toHaveLength(1);
    expect(declarationsIn(errors[0])).toBeUndefined();
  });
});
