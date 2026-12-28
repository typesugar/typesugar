/**
 * A macro used as a value is an error (TS9236) where its function only throws, or does nothing, when it
 * runs: nothing said so, and the call through the value failed at run time.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { defineExpressionMacro, globalRegistry, type MacroDefinition } from "@typesugar/core";
import "@typesugar/contracts/macros";
import "@typesugar/strings/macros";
import "@typesugar/validate/macros";
import { run, transformAll, transformErrors } from "./external-types-harness.js";

/** The names that are reported in `main.ts`, each as it is written there. */
function reportedIn(main: string, files: Record<string, string> = {}): string[] {
  const t = transformAll({ "main.ts": main, ...files });
  return t.located["main.ts"].map(({ severity, message, text }) => {
    expect(severity).toBe("error");
    expect(message).toMatch(/isn't expanded here: it only works/);
    return text;
  });
}

const HEAD = `import { comptime, tailrec, pipe, type Eq, derive } from "typesugar";
import * as T from "typesugar";
import { is, parse } from "@typesugar/validate";
import * as V from "@typesugar/validate";
import { invariant } from "@typesugar/contracts";
import * as S from "@typesugar/strings";
declare function use(...values: unknown[]): void;
`;

describe("a macro used as a value is an error", () => {
  it.each([
    [`export const now = comptime;`, "comptime"],
    [`let now; now = comptime;`, "comptime"],
    [`export const now = T.comptime;`, "T.comptime"],
    [`import now = T.comptime;\nuse(now);`, "now"],
    [`export const { comptime: now } = T;`, "comptime"],
    [`export const { is: isA } = V;`, "is"],
    [`export const all = { is };`, "is"],
    [`export const all = { now: comptime };`, "comptime"],
    [`export const all = [is];`, "is"],
    [`use(is);`, "is"],
    [`use(is<string>);`, "is"],
    [`export const f = is<string>;`, "is"],
    [`export const f = (g = is) => g;`, "is"],
    [`export const f = () => is;`, "is"],
    [`export const f = pipe("a", is<string>);`, "is"],
    [`export const s = "a" ? is : undefined;`, "is"],
    [`is.call(undefined, "a");`, "is"],
    [`export const tail = tailrec;`, "tailrec"],
    [`export const d = derive;`, "derive"],
    [`export const d = T.derive;`, "T.derive"],
    [`export const i = invariant;`, "invariant"],
    [`class A { is = is }\nuse(A);`, "is"],
    [`export const s = (is)<string>()("a");`, "is"],
    ["export const s = S.raw`a`;", "S.raw"],
  ])("%s", (code, name) => {
    expect(reportedIn(HEAD + code)).toEqual([name]);
  });

  it("through a file of the project, also under another name", () => {
    const files = {
      "names.ts": `export { is as isA } from "@typesugar/validate";\nexport * as T from "typesugar";\n`,
    };
    const main = `import { isA, T } from "./names";
import * as N from "./names";
export const all = [isA, T.comptime, isA<string>(), N.T.comptime(() => 1)];
`;
    expect(reportedIn(main, files)).toEqual(["isA", "T.comptime", "N.T.comptime"]);
  });

  it("says what to write instead", () => {
    const t = transformAll({
      "main.ts": `import { comptime, tailrec } from "typesugar";\nexport const all = [comptime, tailrec];\n`,
    });
    expect(t.diagnostics["main.ts"]).toEqual([
      expect.stringContaining("'comptime' isn't expanded here: it only works where it is called"),
      expect.stringContaining("it only works as a decorator or a JSDoc tag"),
    ]);
  });
});

describe("is no use as a value", () => {
  it.each([
    ["a call", `export const ok = [comptime(() => 1), T.comptime(() => 2), is<string>()("a")];`],
    [
      "a type",
      `export type Is = typeof is;\nexport type C = typeof T.comptime;\nexport let eq: Eq<string>;`,
    ],
    ["typeof", `export const kind = [typeof is, typeof T.comptime];`],
    [
      "an export",
      `export { is, comptime as now };\nexport { tailrec } from "typesugar";\nexport * from "typesugar";`,
    ],
    ["the default export", `export default is;`],
    ["an import with another name", `import now = T.comptime;\nexport const n = now(() => 1);`],
    ["a namespace", `export const all = { T };\nexport const N = T;`],
    [
      "another thing of that name",
      `export const f = (is: number) => [is, { is }];\nexport const o = { is: 1, comptime: 2 };\nuse(o.is, o.comptime);`,
    ],
    [
      "a name in a string",
      `declare const vi: any;\nvi.mock("typesugar", () => ({ is: vi.fn(), comptime: vi.fn() }));`,
    ],
    [
      "a function that works when it runs",
      `import * as C from "@typesugar/core";\nexport const all = [pipe, C.invariant, { pipe }, C.config.when];`,
    ],
  ])("%s", (_what, code) => {
    expect(reportedIn(HEAD + code)).toEqual([]);
  });

  it("in code that another macro takes out", () => {
    const code = `import { cfg, comptime } from "typesugar";
export const left = cfg("no.such.setting", [comptime], [1]);`;
    expect(reportedIn(code)).toEqual([]);
  });

  it.each([
    [
      "the file",
      `"use no typesugar";\nimport { comptime } from "typesugar";\nexport const now = comptime;`,
    ],
    [
      "the macros",
      `"use no typesugar macros";\nimport { comptime } from "typesugar";\nexport const now = comptime;`,
    ],
    [
      "the typeclasses",
      `"use no typesugar typeclasses";\nimport { summon } from "typesugar";\nexport const s = summon;`,
    ],
  ])("where typesugar is off for %s", (_what, code) => {
    expect(reportedIn(code)).toEqual([]);
  });
});

it("a macro without the flag stays a value", () => {
  const macro = (name: string, mustExpand?: boolean): MacroDefinition =>
    defineExpressionMacro({
      name,
      module: "@typesugar/transformer", // the virtual project is inside this package
      mustExpand,
      expand: (ctx) => ctx.factory.createNumericLiteral(1),
    });
  globalRegistry.register(macro("valueTestWorks"));
  globalRegistry.register(macro("valueTestThrows", true));
  const own = `export function valueTestWorks() { return 1; }
export function valueTestThrows(): number { throw new Error("not expanded"); }
`;
  const main = `import { valueTestWorks, valueTestThrows } from "./own";
export const all = [valueTestWorks, valueTestThrows];
`;
  expect(reportedIn(main, { "own.ts": own })).toEqual(["valueTestThrows"]);
});
