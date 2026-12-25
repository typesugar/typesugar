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

  const MODEL = {
    "model.ts": `import { Eq } from "typesugar";
export enum Color { Red = "red", Blue = "blue" }
/** @derive(Eq) */
export interface Size { width: number }
export interface Tagged { colors: Set<Color> }
`,
  };

  /** The help for the types in \`source\`, and the errors left once it is pasted below them. */
  function helpFor(source: string): { help: string[] | undefined; left: string[] } {
    const main = `import { Eq } from "typesugar";\n${source}`;
    const errors = transformErrors(transformAll({ ...MODEL, "main.ts": main }))["main.ts"] ?? [];
    expect(errors.join("\n")).toContain("TS9106");
    const help = errors.map(declarationsIn).find((d) => d !== undefined);
    const lines = help?.split("\n").filter((l) => l.startsWith("/**"));
    const values = lines?.map((l) => l.replace(/^\/\*\* @impl \*\/ export const /, ""));
    if (help === undefined) return { help: values, left: [] };
    const after = transformAll({ ...MODEL, "main.ts": `${main}\n${help}\n` });
    return { help: values, left: [...after.diagnostics["main.ts"], ...typecheck(after.code)] };
  }

  const field = (type: string) => `/** @derive(Eq) */\nexport interface S { a: ${type} }\n`;

  it.each<[name: string, source: string, help: string[]]>([
    [
      "a named union of literals, which the instance for string serves",
      `type Role = "read" | "write";\n${field("Set<Role>")}`,
      [`eqSetRole: Eq<Set<Role>> = eqSet(eqString);`],
    ],
    [
      "an enum",
      `import { Color as Hue } from "./model";\n${field("Map<Hue, 1 | 2>")}`,
      [`eqMapHue12: Eq<Map<Hue, 1 | 2>> = eqMap(eqString, eqNumber);`],
    ],
    [
      "containers and arrays inside a container",
      field("Map<string, Set<string[]>>"),
      [
        `eqMapStringSetString: Eq<Map<string, Set<string[]>>> = eqMap(eqString, eqSet(eqArray(eqString)));`,
      ],
    ],
    ["booleans", field("Set<boolean>"), [`eqSetBoolean: Eq<Set<boolean>> = eqSet(eqBoolean);`]],
    [
      "a derived type of another file",
      `import { Size } from "./model";\n${field("Set<Size>")}`,
      [`eqSetSize: Eq<Set<Size>> = eqSet(summon<Eq<Size>>());`],
    ],
    [
      "the type itself",
      `/** @derive(Eq) */\nexport interface Tree { kids: Map<string, Tree> }`,
      [`eqMapStringTree: Eq<Map<string, Tree>> = eqMap(eqString, summon<Eq<Tree>>());`],
    ],
    [
      "an alias of a container",
      `type Ids = Set<string>;\n${field("Ids")}`,
      [`eqIds: Eq<Ids> = eqSet(eqString);`],
    ],
    [
      "two types with one name for their instance, one of them in use",
      `const eqSetString = 1;\n/** @derive(Eq) */
export interface S { a: Set<string>; b: Set<string[]>; c: number }\nexport const n = eqSetString;`,
      [
        `eqSetString2: Eq<Set<string>> = eqSet(eqString);`,
        `eqSetString3: Eq<Set<string[]>> = eqSet(eqArray(eqString));`,
      ],
    ],
    [
      "an instance the file declares, before the shipped one",
      `/** @impl */ export const anyCase: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};\n${field("Set<string>")}`,
      [`eqSetString: Eq<Set<string>> = eqSet(summon<Eq<string>>());`],
    ],
    [
      "functions the file imports already",
      `import { eqSet, eqNumber } from "@typesugar/std";\n${field("Set<number>")}
export const eqNumbers = eqSet(eqNumber);`,
      [`eqSetNumber: Eq<Set<number>> = eqSet(eqNumber);`],
    ],
  ])("gives code that compiles for %s", (_name, source, help) => {
    const { help: given, left } = helpFor(source);
    expect(given).toEqual(help);
    expect(left).toEqual([]);
  });

  it("names a type of the file that needs the derive first", () => {
    const plain = "export interface Plain { n: number }\n";
    const { diagnostics } = transformAll({
      "main.ts": `import { Eq } from "typesugar";\n${plain}${field("Set<Plain>")}`,
    });
    expect(diagnostics["main.ts"].join("\n")).toContain("Plain needs @derive(Eq) for this too.");
    const { help, left } = helpFor(`/** @derive(Eq) */\n${plain}${field("Set<Plain>")}`);
    expect(help).toEqual([`eqSetPlain: Eq<Set<Plain>> = eqSet(summon<Eq<Plain>>());`]);
    expect(left).toEqual([]);
  });

  it.each<[name: string, source: string]>([
    ["a type no package has a function for", field("WeakMap<object, string>")],
    ["contents that can be null", field("Map<string, number | null>")],
    ["contents of an unknown type", field("Map<string, unknown>")],
    ["contents without an instance", `interface Plain { at: Date }\n${field("Set<Plain>")}`],
    ["a type parameter", `/** @derive(Eq) */\nexport interface Box<T> { a: Set<T> }`],
    [
      "a type the file doesn't import",
      `import type { Tagged } from "./model";\n/** @derive(Eq) */\nexport interface S extends Tagged { n: number }`,
    ],
    [
      "a function whose name is taken",
      `const eqSet = 1;\n${field("Set<string>")}\nexport { eqSet };`,
    ],
  ])("gives no code for %s", (_name, source) => {
    expect(helpFor(source).help).toBeUndefined();
  });
});
