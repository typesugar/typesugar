/**
 * A call of a same-file `@extension` object's function inside a macro's label
 * block, above the object (PEP-070 D6), where the program isn't written with
 * function calls (ts-patch, the playground). A comprehension's expansion puts the
 * call in a callback, so it is not reported as running before the object is
 * initialized; any other block runs where it is written. Everywhere else TypeScript
 * sees `Ops.triple(7)`, and says so itself (TS2448). Lives here, not with
 * the other tests of the object form, because `transformer-core` doesn't have
 * std's label macros.
 */
import { describe, it, expect } from "vitest";
import "@typesugar/std/macros";
import { transformCode } from "@typesugar/transformer-core";
import { transformCode as withFunctionCalls } from "@typesugar/transformer";

const OBJECT = `
/** @extension */
const Ops = { triple: (n: number) => n * 3 };
export {};
`;

let n = 0;
const errorsOf = (body: string, imports: string) =>
  transformCode(imports + body + OBJECT, { fileName: `pep070-d6-${n++}.ts` })
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.message);

describe("a call in a label block above the @extension object", () => {
  const DO = `import "@typesugar/std/syntax/do";\n`;
  const P = (value: string) => `Promise.resolve(${value})`;
  it.each([
    ["let:", `seq: { a << ${P("1")}; b << ${P("(2).triple()")}; } yield: { void (a + b); }`, DO],
    ["let:'s first bind", `seq: { a << ${P("(1).triple()")}; } yield: { void a; }`, DO],
    ["seq:", `seq: { a << ${P("1")}; b << ${P("(2).triple()")}; } yield: { void (a + b); }`, DO],
    ["par:", `par: { a << ${P("(1).triple()")}; b << ${P("2")}; } yield: { void (a + b); }`, DO],
    ["all:", `par: { a << ${P("(1).triple()")}; b << ${P("2")}; } yield: { void (a + b); }`, DO],
    ["yield:", `seq: { a << ${P("1")}; } yield: { void (a + (3).triple()); }`, DO],
    [
      "pure:",
      `par: { a << ${P("1")}; b << ${P("2")}; } pure: { void (a + b + (3).triple()); }`,
      DO,
    ],
    [
      "a renamed label",
      `go: { a << ${P("1")}; } yield: { void (a + (3).triple()); }`,
      `import { seq as go } from "@typesugar/std/syntax/do";\n`,
    ],
  ])("is not reported in %s", (_name, body, imports) => {
    expect(errorsOf(body, imports)).toEqual([]);
  });

  it.each([
    [
      "match:",
      `match: switch (7 as number) { case 7: (7).triple(); break; default: }`,
      `import "@typesugar/std/syntax/match";\n`,
    ],
    // Without the import these are ordinary labels.
    ["a block labelled let:", `{ seq: { (7).triple(); } }`, ``],
    [
      "a statement after a comprehension",
      `par: { a << [1]; } yield: { void a; }\n(7).triple();`,
      DO,
    ],
    [
      "a label after a comprehension that isn't its own",
      `par: { a << [1]; } other: { (7).triple(); }`,
      DO,
    ],
  ])("is reported in %s", (_name, body, imports) => {
    expect(errorsOf(body, imports)).toContainEqual(
      expect.stringMatching(/runs before 'Ops' is initialized/)
    );
  });

  it("is a function call for TypeScript otherwise", () => {
    const { code } = withFunctionCalls(`(7).triple();${OBJECT}`, { fileName: "pep070-d6.ts" });
    expect(code).toContain("Ops.triple((7));");
  });
});
