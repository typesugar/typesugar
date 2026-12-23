/**
 * A call of a same-file `@extension` object's function inside a macro's label
 * block, above the object (PEP-070 D6). A comprehension's expansion puts the
 * call in a callback, so it is not reported as running before the object is
 * initialized; any other block runs where it is written. Lives here, not with
 * the other tests of the object form, because `transformer-core` has neither
 * std's label macros nor the rewrite of a block in expression position.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type * as ts from "typescript";
import "@typesugar/std/macros";
import { transformCode } from "@typesugar/transformer";
import { defineLabeledBlockMacro, globalRegistry } from "@typesugar/core";

const NOW = "@pep070-d6/now/syntax";
const OBJECT = `
/** @extension */
const Ops = { triple: (n: number) => n * 3 };
export {};
`;

beforeAll(() => {
  // A block macro that is no comprehension, for expression position.
  globalRegistry.register(
    defineLabeledBlockMacro({
      name: "pep070Now",
      label: "now",
      syntaxModule: NOW,
      expandExpression: (_ctx, main) => {
        const { statement } = main as unknown as {
          statement: { statements: Array<{ expression: ts.Expression }> };
        };
        return statement.statements[0].expression;
      },
    })
  );
});

let n = 0;
const errorsOf = (body: string, imports: string) =>
  transformCode(imports + body + OBJECT, { fileName: `pep070-d6-${n++}.ts` })
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.message);

describe("a call in a label block above the @extension object", () => {
  const DO = `import "@typesugar/std/syntax/do";\n`;
  const P = (value: string) => `Promise.resolve(${value})`;
  it.each([
    ["let:", `let: { a << ${P("1")}; b << ${P("(2).triple()")}; } yield: { void (a + b); }`, DO],
    ["let:'s first bind", `let: { a << ${P("(1).triple()")}; } yield: { void a; }`, DO],
    ["seq:", `seq: { a << ${P("1")}; b << ${P("(2).triple()")}; } yield: { void (a + b); }`, DO],
    ["par:", `par: { a << ${P("(1).triple()")}; b << ${P("2")}; } yield: { void (a + b); }`, DO],
    ["all:", `all: { a << ${P("(1).triple()")}; b << ${P("2")}; } yield: { void (a + b); }`, DO],
    ["yield:", `let: { a << ${P("1")}; } yield: { void (a + (3).triple()); }`, DO],
    [
      "pure:",
      `par: { a << ${P("1")}; b << ${P("2")}; } pure: { void (a + b + (3).triple()); }`,
      DO,
    ],
    ["yield: of a value", `export const r = let: { a << ${P("1")}; } yield: a + (3).triple()`, DO],
    ["a value in a call", `void [let: { a << ${P("1")}; } yield: a + (3).triple()];`, DO],
    [
      "a renamed label",
      `go: { a << ${P("1")}; } yield: { void (a + (3).triple()); }`,
      `import { let as go } from "@typesugar/std/syntax/do";\n`,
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
    ["another macro's block, as a value", `void [now: { (7).triple(); }];`, `import "${NOW}";\n`],
    [
      "another macro's block that awaits, as a value",
      `void [now: { await Promise.resolve((7).triple()); }];`,
      `import "${NOW}";\n`,
    ],
    // Without the import these are ordinary labels.
    ["a block labelled let:", `{ let: { (7).triple(); } }`, ``],
    [
      "a statement after a comprehension",
      `all: { a << [1]; } yield: { void a; }\n(7).triple();`,
      DO,
    ],
    [
      "a label after a comprehension that isn't its own",
      `all: { a << [1]; } other: { (7).triple(); }`,
      DO,
    ],
  ])("is reported in %s", (_name, body, imports) => {
    expect(errorsOf(body, imports)).toContainEqual(
      expect.stringMatching(/runs before 'Ops' is initialized/)
    );
  });
});
