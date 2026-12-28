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

/** The names that are reported in `main.ts`, as the messages give them. */
function reportedIn(main: string, files: Record<string, string> = {}): string[] {
  const t = transformAll({ "main.ts": main, ...files });
  return t.located["main.ts"].map(({ severity, message }) => {
    expect(severity).toBe("error");
    expect(message).toMatch(/'.*' isn't expanded here: it only works/);
    return message.split("'")[1];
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
    [`export const { comptime: now } = T;`, "T.comptime"],
    [`export const { is: isA } = V;`, "V.is"],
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
    [`const N = T;\nuse(N.comptime);`, "N.comptime"],
    [`const N = T;\nuse(N.derive);`, "N.derive"],
    [`const N = T;\nexport const { comptime: now } = N;`, "N.comptime"],
    [`export const f = () => { const N = V; return [N.is]; };`, "N.is"],
    [`use(typeof [is]);`, "is"],
    [`use((T).comptime(() => 1));`, "(T).comptime"],
    ["const N = S;\nuse(N.regex`a`);", "N.regex"],
    [`use(pipe(() => 1, comptime));`, "comptime"],
    [`use(pipe(() => 1, T.comptime));`, "T.comptime"],
  ])("%s", (code, name) => {
    expect(reportedIn(HEAD + code)).toEqual([name]);
  });

  it("and a function that loses its instance there is TS9018: each place has one of the two", () => {
    const main = `import { comptime, implicit, type Eq } from "typesugar";
function same(a: number, E: Eq<number> = implicit()): boolean { return E.equals(a, 1); }
type F = (a: any) => unknown;
declare function use(...all: F[]): void;
use(comptime);
use(same);
use(comptime, same);
export const all: F[] = [same, comptime];
`;
    const errors = transformAll({ "main.ts": main }).located["main.ts"];
    const found = errors.map(({ line, message }) => `${line}: ${/TS\d+/.exec(message)![0]}`);
    expect(found.sort()).toEqual([
      "5: TS9236",
      "6: TS9018",
      "7: TS9018",
      "7: TS9236",
      "8: TS9018",
      "8: TS9236",
    ]);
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

  const onlyWorks = (where: string) => `it only works ${where}`;
  const callIt =
    "Call it here, or pass on what a call gives. To give it another name, rename its import";

  it.each([
    ["a call's macro", `use(comptime);`, onlyWorks("where it is called"), callIt],
    [
      "a tag's",
      `import { regex } from "@typesugar/strings";\nuse(regex);`,
      onlyWorks("as the tag of a template"),
      "To give it another name, rename its import",
    ],
    ["a decorator's", `use(invariant);`, onlyWorks("as a decorator\n"), "rename its import"],
    ["a JSDoc tag's", `use(tailrec);`, onlyWorks("as a JSDoc tag\n"), "rename its import"],
    [
      "one that is either",
      `use(derive);`,
      onlyWorks("as a decorator or a JSDoc tag\n"),
      "`export { derive }`",
    ],
    [
      "a call through two namespaces",
      `import * as P from "./names";\nP.T.comptime(() => 1);`,
      onlyWorks("where it is called, by its own name or as a member of one namespace"),
      "Import `comptime` by name, and write that name here.",
    ],
    [
      "a tag through a namespace",
      "use(S.regex`a`);",
      onlyWorks("as the tag of a template, by its own name"),
      "Import `regex` by name, and write that name here.",
    ],
  ])("says where it works and what to write: %s", (_what, code, where, help) => {
    const t = transformAll({
      "main.ts": HEAD + code,
      "names.ts": `export * as T from "typesugar";\n`,
    });
    const said = t.located["main.ts"];
    expect(said).toHaveLength(1);
    expect(`${said[0].message}\n`).toContain(where);
    expect(said[0].help).toContain(help);
  });

  it("at the end of a long chain", () => {
    const sum = Array.from({ length: 20_000 }, (_, i) => `n${i % 7}`).join(" + ");
    const names = Array.from({ length: 7 }, (_, i) => `declare const n${i}: string;`).join("\n");
    expect(reportedIn(`${HEAD}${names}\nuse(${sum} + is, comptime(() => 1));`)).toEqual(["is"]);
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
    ["void", `void is;\nvoid T.comptime;`],
    ["the default export", `export default is;`],
    ["an import with another name", `import now = T.comptime;\nexport const n = now(() => 1);`],
    ["a namespace", `export const all = { T };\nexport const N = T;`],
    [
      "another thing of that name",
      `export const f = (is: number) => [is, { is }];\nexport const o = { is: 1, comptime: 2 };\nuse(o.is, o.comptime);`,
    ],
    ["the rest of a namespace under a macro's name", `export const { ...comptime } = T;`],
    [
      "a member of one of typesugar's own types",
      `import type { TypeRewriteProvider } from "@typesugar/core";
export const f = (p: TypeRewriteProvider) => [p.derive];
export const g = (p: TypeRewriteProvider) => { const { derive } = p; return derive; };`,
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
  globalRegistry.register(macro("valueTest.works"));
  globalRegistry.register(macro("valueTest.throws", true));
  const own = `export function valueTestWorks() { return 1; }
export function valueTestThrows(): number { throw new Error("not expanded"); }
export const valueTest = { works: valueTestWorks, throws: valueTestThrows };
`;
  const main = `import { valueTestWorks, valueTestThrows, valueTest } from "./own";
export const all = [valueTestWorks, valueTestThrows];
export const members = [valueTest.works, valueTest.throws, valueTest.throws()];
`;
  const reported = ["valueTestThrows", "valueTest.throws"];
  expect(reportedIn(main, { "own.ts": own })).toEqual(reported);
});
