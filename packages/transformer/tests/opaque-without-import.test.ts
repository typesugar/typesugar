/** An `@opaque` tag in a file that doesn't import typesugar is an error, with the import as its fix. */
import { describe, it, expect } from "vitest";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { applyEdits } from "../src/fix.js";
import { transformCode } from "../src/pipeline.js";

const fileName = path.join(path.dirname(fileURLToPath(import.meta.url)), "__cents.ts");
const CENTS = `/** @opaque number */
export interface Cents { readonly value: number; twice(): number }
/** @opaque-identity */
export function Cents(value: number): Cents { return value as unknown as Cents; }
export function twice(self: Cents): number { return (self as unknown as number) * 2; }
`;

const errorsOf = (source: string) =>
  transformCode(source, { fileName }).diagnostics.filter((d) => d.severity === "error");

describe("@opaque in a file without a typesugar import", () => {
  it.each([
    ["no import at all", ""],
    ["an import of another package", `import * as ts from "typescript";\n`],
  ])("%s: TS9237 at the tag, and its fix makes the file right", (_, imports) => {
    const source = imports + CENTS;
    const errors = errorsOf(source);
    expect(errors.map((d) => d.code)).toEqual([9237]);
    const [error] = errors;
    expect(source.slice(error.start).startsWith("@opaque number")).toBe(true);
    const [fix] = error.data!.fixes;
    expect(fix).toMatchObject({ preferred: true, safe: false });
    const fixed = applyEdits(source, fix.edits);
    expect(fixed).toContain(`import "typesugar/required";`);
    expect(errorsOf(fixed)).toEqual([]);
  });

  it.each([
    ["typesugar", `import "typesugar";\n`],
    [
      "core's guard, for a package that can't depend on typesugar",
      `import "@typesugar/core/required";\n`,
    ],
  ])("an import of %s is enough", (_, imports) => {
    expect(errorsOf(imports + CENTS)).toEqual([]);
    // The macro runs: it reports a tag without a type.
    const untyped = `${imports}/** @opaque */\nexport interface X { trim(): string }\n`;
    expect(
      errorsOf(untyped)
        .map((d) => d.message)
        .join()
    ).toContain("missing the underlying type");
  });

  it.each([
    ["without a type", "/** @opaque */\nexport interface X { a: 1 }\n"],
    ["in a sentence", "/** An `@opaque number` is erased. */\nexport interface X { a: 1 }\n"],
    ["on something else than an interface", "/** @opaque handle */\nexport const x = 1;\n"],
    [
      "for the users of a package that is built without the transformer",
      "/** @opaque number */\nexport interface X /* @ts-no-typesugar macros */ { a: 1 }\n",
    ],
    ["where macros are off", `"use no typesugar macros";\n${CENTS}`],
  ])("a tag %s is documentation", (_, source) => {
    expect(errorsOf(source)).toEqual([]);
  });
});
