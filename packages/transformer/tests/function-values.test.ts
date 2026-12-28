/**
 * What TS9018 says and suggests, for a function that loses its instance as a value (PEP-080). Which
 * uses are reported, and where: the check corpus's `function-values.ts`. That the fixed code runs:
 * cli-fix.test.ts.
 */
import { describe, expect, it } from "vitest";
import { transformAll } from "./external-types-harness.js";

const LIB = `import { implicit, type Implicit } from "typesugar";
/** @typeclass */ export interface Label<A> { label(a: A): string }
/** @impl */ export const labelNumber: Label<number> = { label: (n) => String(n) };
export function labelOf<A>(a: A, L: Label<A> = implicit()): string { return L.label(a); }
export function fmtNum(a: number, L: Label<number> = implicit()): string { return L.label(a); }
export class Db { constructor(readonly n: number, readonly L: Label<number> = implicit()) {} }
export type F = (a: number) => string;
export declare function pipe<A, B, C>(f: (a: A) => B, g: (b: B) => C): (a: A) => C;
`;
const IMPORTS = `import { Db, type F, fmtNum, labelOf, pipe } from "./lib.js"; void [Db, fmtNum, labelOf, pipe];
`;

/** The one message for `use`, by lines without their margin. */
function linesOf(use: string, name = "main.ts"): string[] {
  const imports = name.endsWith(".js") ? IMPORTS.replace("type F, ", "") : IMPORTS;
  const files = { "lib.ts": LIB, [name]: imports + use };
  const options = { allowJs: true, checkJs: true };
  const [error, ...more] = transformAll(files, [name], options).located[name];
  expect(more).toEqual([]);
  return error.message.split("\n").map((line) => line.trim());
}
const helpOf = (use: string): string | undefined =>
  linesOf(use)
    .find((line) => line.startsWith("= help: "))
    ?.slice("= help: ".length);

describe("a function used as a value", () => {
  it("says what is lost, and how it is used there", () => {
    const lines = linesOf("const f: F = labelOf; void f;");
    expect(lines[0]).toContain(
      "[TS9018] `labelOf` loses its instance `L` here. A call of it would throw"
    );
    expect(lines).toContain(
      "= note: It is used as `F`, and nothing fills it in for a call of that"
    );
    expect(lines).toContain("= help: Write a function that calls it: (a) => labelOf(a)");
  });

  it("says when the place passes something else for the instance", () => {
    expect(linesOf("[1].map(labelOf);")).toContain(
      "= note: It is used as `(value: number, index: number, array: number[]) => unknown`, which passes something else there"
    );
  });

  it.each([
    [
      "a member",
      "declare const o: { f: typeof labelOf }; const f: F = o.f; void f;",
      "(a) => o.f(a)",
    ],
    ["a type argument", "const f: F = labelOf<number>; void f;", "(a) => labelOf<number>(a)"],
    [
      "a place that takes its types from the function",
      "pipe(fmtNum, (s) => s.length);",
      "(a: number) => fmtNum(a)",
    ],
    [
      "a function whose parameter has the name of what is called",
      "declare const a: { f: typeof labelOf }; const f: F = a.f; void f;",
      "(arg1) => a.f(arg1)",
    ],
    [
      "a place that passes a list",
      "const f: (...args: [number]) => string = fmtNum; void f;",
      "(a) => fmtNum(a)",
    ],
    [
      "a place that can be another function too",
      "declare let f: F | ((a: number, b: string) => string); f = fmtNum;",
      "(a: number) => fmtNum(a)",
    ],
    [
      "a function whose own names can't all be used",
      'declare function pat(arg2: number, { n }: { n: number }, L?: Implicit<Label<number>>): string; import type { Implicit } from "typesugar"; import type { Label } from "./lib.js"; const f: (a: number, b: { n: number }) => string = pat; void f;',
      "(arg2, arg2_) => pat(arg2, arg2_)",
    ],
    [
      "a place with overloads, one of which passes more",
      'declare const two: (a: number, b?: number, L?: Implicit<Label<number>>) => string; import type { Implicit } from "typesugar"; import type { Label } from "./lib.js"; const f: { (a: number): string; (a: number, b: number): string } = two; void f;',
      "(a, b) => two(a, b)",
    ],
    [
      "a place that passes less than the function takes",
      'declare function two(a: number, b?: number, L?: Implicit<Label<number>>): string; import type { Implicit } from "typesugar"; import type { Label } from "./lib.js"; const f: F = two; void f;',
      "(a) => two(a)",
    ],
  ])("writes a function that calls it: %s", (_, use, arrow) => {
    expect(helpOf(use)).toBe(`Write a function that calls it: ${arrow}`);
  });

  it("writes no types in JavaScript", () => {
    const helps = (use: string) =>
      linesOf(use, "main.js").find((line) => line.startsWith("= help: "));
    expect(helps("/** @type {(a: number) => string} */ const f = labelOf; void f;")).toBe(
      "= help: Write a function that calls it: (a) => labelOf(a)"
    );
    expect(helps("pipe(fmtNum, (s) => s.length);")).toBe(
      "= help: Write a function that calls it: (a) => fmtNum(a)"
    );
  });

  it("asks for the type where nothing says it", () => {
    expect(helpOf("pipe(labelOf, (s: string) => s.length);")).toBe(
      "Say for which type it is: labelOf<…>"
    );
  });

  it("asks for one type where the place is for all of them", () => {
    expect(helpOf("const f: <T>(a: T) => string = labelOf; void f;")).toBe(
      "Say one type in its place, instead of `T`: an instance is for one"
    );
  });

  it("says to keep what is waited for", () => {
    const use = "const p = Promise.resolve(fmtNum); const f: F = await p; void f; export {};";
    expect(helpOf(use)).toBe(
      "Keep what it gives in a constant, and write a function that calls that"
    );
  });

  it("a class", () => {
    expect(helpOf("const make: new (n: number) => Db = Db; void make;")).toBe(
      "Pass a class that extends it: class extends Db { constructor(n) { super(n); } }"
    );
  });
});

describe("a function in a value", () => {
  const TABLE = "const table = { label: labelOf };\n";

  it.each([
    ["an object", "table.label", `${TABLE}const api: { label: F } = table; void api;`],
    [
      "a key that is a symbol",
      "table[key]",
      "declare const key: unique symbol; const table = { [key]: fmtNum }; const api: { [key]: F } = table; void api;",
    ],
    [
      "a key that is no name",
      'table["on-1"]',
      'const table = { "on-1": fmtNum }; const api: { "on-1": F } = table; void api;',
    ],
    [
      "a Map",
      "all[…]",
      'const all = new Map([["a", fmtNum]]); const f: ReadonlyMap<string, F> = all; void f;',
    ],
    ["a promise", "p[…]", "const p = Promise.resolve(fmtNum); const f: Promise<F> = p; void f;"],
    [
      "what a function gives",
      "make(…)",
      "const make = () => fmtNum; const f: () => F = make; void f;",
    ],
    [
      "what a function takes",
      "f of use",
      "const use = (f: F): string => f(1); const t: (f: typeof labelOf) => string = use; void t;",
    ],
  ])("names the function by its place in the value: %s", (_, name, use) => {
    expect(linesOf(use)[0]).toContain(`[TS9018] \`${name}\` loses its instance \`L\` here`);
  });

  it.each([
    [
      "where it was put in",
      `${TABLE}const api: { label: F } = table; void api;`,
      "Write a function where it is put in (main.ts:2): label: (a: number) => labelOf(a)",
    ],
    [
      "a member with a type of its own",
      "declare const table: { label: typeof labelOf }; const api: { label: F } = table; void api;",
      "Write a function that calls it: (a) => table.label(a)",
    ],
    [
      "in a promise",
      "const p = Promise.resolve(fmtNum); const q: Promise<F> = p; void q;",
      "Put a function there that calls `fmtNum`",
    ],
    [
      "a class",
      "const t = { Db }; const u: { Db: new (n: number) => Db } = t; void u;",
      "Put a class there that extends `Db`, with a constructor that calls super()",
    ],
  ])("%s", (_, use, help) => {
    expect(helpOf(use)).toBe(help);
  });
});

it("names what a file exports by default as code gets at it", () => {
  const files = {
    "lib.ts": `${LIB}export default fmtNum;`,
    "main.ts": `import * as lib from "./lib.js"; export const api: { default: lib.F } = lib;`,
  };
  const [error] = transformAll(files, ["main.ts"]).located["main.ts"];
  expect(error.message).toContain("`lib.default` loses its instance");
  expect(error.message).toContain("(a) => lib.default(a)");
});

it("finds a loss after a use of the same types where nothing is lost", () => {
  const either = `${IMPORTS}import type { Label } from "./lib.js";
declare function set(f: string | F | ((a: number, L: Label<number>) => string)): void; set(fmtNum);
`;
  const { located } = transformAll(
    { "lib.ts": LIB, "main.ts": `${either}export const f: F = fmtNum;` },
    ["main.ts"]
  );
  expect(located["main.ts"].map(({ message }) => message.split("\n")[0])).toEqual([
    expect.stringContaining("[TS9018] `fmtNum`"),
  ]);
});

describe("a function that is used in", () => {
  const errorsIn = (use: string, name = "main.ts"): readonly string[] => {
    const imports = name.endsWith(".js") ? IMPORTS.replace("type F, ", "") : IMPORTS;
    const files = { "lib.ts": LIB, [name]: imports + use };
    const { located } = transformAll(files, [name], { allowJs: true, checkJs: true });
    return located[name].map(({ message }) => /TS\d+/.exec(message)![0]);
  };

  it.each([
    [
      "a function",
      "/** @type {() => (a: number) => string} */ export function g() { return labelOf; }",
    ],
    ["the default export", "/** @type {(a: number) => string} */ export default fmtNum;"],
  ])("JavaScript, with a type for %s", (_, use) => {
    expect(errorsIn(use, "main.js")).toEqual(["TS9018"]);
  });

  it("code that typesugar leaves alone isn't reported", () => {
    const use = 'export function f(): F { "use no typesugar"; return labelOf; }';
    expect(errorsIn(use)).toEqual([]);
  });

  it("a line whose error is expected isn't reported", () => {
    expect(errorsIn("// @ts-expect-error: it passes an index\n[1].map(fmtNum);")).toEqual([]);
  });
});

it("comes to an end where the types have none", () => {
  // Each method gives another type of its class, so comparing them all takes 20 to the power of the depth.
  const methods = Array.from({ length: 20 }, (_, i) => `m${i}<B>(f: (a: A) => B): this_<B[]>;`);
  const classOf = (name: string) =>
    `interface ${name}<A> { value: A; ${methods.join(" ").replaceAll("this_", name)} }`;
  const main = `${IMPORTS}${classOf("Seq")} ${classOf("List")}
declare const seq: Seq<string>; const list: List<unknown> = seq as List<unknown>; void list;
declare const other: Seq<number>; const wide: List<unknown> = other; void wide;`;
  const { located } = transformAll({ "lib.ts": LIB, "main.ts": main }, ["main.ts"]);
  expect(located["main.ts"]).toEqual([]);
});
