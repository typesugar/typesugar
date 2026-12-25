/**
 * `@derive` on a type declared in a function or a block (PEP-073 Wave 0). On
 * 0.5.0 it wrote a `namespace` there, which TypeScript doesn't allow (TS1235),
 * so `check --strict` failed on a program that ran.
 */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import "@typesugar/std/macros";
import { run, transformAll, transformErrors, typecheck } from "./external-types-harness.js";

const ALL = ["Eq", "Ord", "Hash", "Show", "Clone", "Debug", "Json", "Default", "TypeGuard"];
const HEAD =
  `import { derive, summon } from "typesugar";\n` +
  `import "@typesugar/std/syntax/eq/ops";\n` +
  `import type { ${ALL.join(", ")} } from "@typesugar/std";\n`;

/** The transformed code, after a check that it has no errors and passes the type checker. */
function transform(source: string): string {
  const t = transformAll({ "main.ts": HEAD + source });
  expect(transformErrors(t)).toEqual({});
  expect(typecheck(t.code)).toEqual([]);
  return t.code["main.ts"];
}

const runMain = (code: string) =>
  run({ "main.ts": code }, "main.ts", {
    "@typesugar/std": std,
    "@typesugar/std/syntax/eq/ops": {},
  }) as any;

describe("@derive on a type in a function", () => {
  it("writes one constant for an interface, with every derive", () => {
    const code = transform(`export function same(x: string, y: string) {
  /** @derive(Eq, Clone) */
  interface Local { name: string }
  const a: Local = { name: x };
  const b: Local = { name: y };
  return [a === b, summon<Eq<Local>>().equals(a, Local.Clone.clone(a))];
}`);
    expect(code).not.toContain("namespace");
    expect(code.match(/const Local = \{/g)).toHaveLength(1);
    expect(code).toMatch(/const Local = \{\s*Eq: \{ equals: /);
    expect(runMain(code).same("a", "a")).toEqual([true, true]);
    expect(runMain(code).same("a", "b")).toEqual([false, true]);
  });

  it("writes static members for a class", () => {
    const code = transform(`export function same(x: number, y: number) {
  /** @derive(Eq, Clone) */
  class Local { constructor(readonly n: number) {} }
  const copy = Local.Clone.clone(new Local(x));
  return [new Local(x) === new Local(y), copy instanceof Local, copy.n];
}`);
    expect(code).not.toContain("namespace");
    expect(code).toContain("static readonly Eq = { equals: ");
    expect(code).toContain("static readonly Clone = { clone: ");
    expect(runMain(code).same(1, 1)).toEqual([true, true, 1]);
    expect(runMain(code).same(1, 2)).toEqual([false, true, 1]);
  });

  it("works in a block, for an alias, and for a type that holds itself", () => {
    const code = transform(`export const out: boolean[] = [];
if (out.length === 0) {
  /** @derive(${["Eq", "Clone", "Debug", "Json", "TypeGuard"].join(", ")}) */
  type Tree = { kind: "leaf"; n: number } | { kind: "node"; left: Tree; right: Tree };
  const leaf = (n: number): Tree => ({ kind: "leaf", n });
  const a: Tree = { kind: "node", left: leaf(1), right: leaf(2) };
  const b: Tree = { kind: "node", left: leaf(1), right: leaf(2) };
  const c: Tree = { kind: "node", left: leaf(1), right: leaf(3) };
  const copy: Tree = Tree.Clone.clone(a);
  out.push(a === b, a === c, copy === a, Object.is(copy, a));
}`);
    expect(code).toContain("const Tree = {");
    expect(runMain(code).out).toEqual([true, false, true, false]);
  });

  it("merges several @derive tags of one type", () => {
    const code = transform(`export function f() {
  /**
   * @derive(Eq)
   * @derive(Debug)
   */
  interface Local { n: number }
  return Local.Debug.debug({ n: 1 }) + String(Local.Eq.equals({ n: 1 }, { n: 1 }));
}`);
    expect(code.match(/const Local = \{/g)).toHaveLength(1);
    expect(runMain(code).f()).toBe("Local { n: 1 }true");
  });

  it("adds to the function that @derive(Destructure) writes", () => {
    const code = transform(`import type { Destructure } from "@typesugar/std";
export function f(x: number) {
  /** @derive(Eq, Destructure) */
  interface Local { x: number }
  const a: Local = Local(1);
  const b: Local = { x };
  return a === b;
}`);
    expect(code).toContain("Local.Eq = { equals: ");
    expect([runMain(code).f(1), runMain(code).f(2)]).toEqual([true, false]);
  });

  it("every typeclass passes the type checker", () => {
    const list = ALL.join(", ");
    const code = transform(`export function f() {
  /** @derive(${list}) */
  interface Item { n: number; s: string }
  /** @derive(${list}) */
  class Local { n = 0; s = "" }
  return [Item.Show.show({ n: 1, s: "a" }), Local.Hash.hash(new Local())];
}`);
    expect(code).not.toContain("namespace");
    for (const tc of ALL) expect(code).toContain(`static readonly ${tc} = `);
  });

  it("writes no namespace for an @impl in a function either", () => {
    const code = transform(`class Point { constructor(readonly x: number) {} }
export function f(x: number) {
  /** @impl */
  const eqPoint: Eq<Point> = {
    equals: (a, b) => a.x === b.x,
    notEquals: (a, b) => a.x !== b.x,
  };
  return eqPoint.equals(new Point(1), new Point(x));
}`);
    expect(code).not.toContain("namespace");
    expect([runMain(code).f(1), runMain(code).f(2)]).toEqual([true, false]);
  });

  it("keeps the namespace at the top level and in a namespace", () => {
    const code = transform(`/** @derive(Eq) */
export interface Top { n: number }
export namespace Inner {
  /** @derive(Eq) */
  export interface Nested { n: number }
}`);
    expect(code).toContain("export namespace Top {");
    expect(code).toContain("export namespace Nested {");
  });
});
