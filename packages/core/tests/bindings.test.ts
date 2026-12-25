import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { bindingOf, forEachDescendant, isMadeAtRunTime } from "@typesugar/core";

/** A program of `main.ts` and what it imports. */
function programOf(files: Record<string, string>): ts.Program {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    jsx: ts.JsxEmit.Preserve,
  };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name, target) => {
    const text = files[name.replace(/^\//, "")];
    return text === undefined ? undefined : ts.createSourceFile(name, text, target, true);
  };
  host.fileExists = (name) => name.replace(/^\//, "") in files;
  host.getCurrentDirectory = () => "/";
  return ts.createProgram(["/main.ts"], options, host);
}

/** Each name of `code` that has a binding, with whether TypeScript finds the same symbol at it. */
function compared(code: string): { bound: string[]; differ: string[] } {
  const program = programOf({
    "main.ts": code,
    "other.ts": `
      export const a = 1, b = 2, c = 3;
      export class K { static s = 1; }
      export interface I { x: number }
      export default function d() {}
    `,
  });
  const checker = program.getTypeChecker();
  const file = program.getSourceFile("/main.ts")!;
  const bound: string[] = [];
  const differ: string[] = [];
  forEachDescendant(file, (node) => {
    if (!ts.isIdentifier(node)) return;
    const binding = bindingOf(node);
    if (!binding) return;
    bound.push(node.text);
    if (checker.getSymbolAtLocation(node) !== checker.getSymbolAtLocation(binding.name)) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart());
      differ.push(`${node.text} on line ${line + 1}`);
    }
  });
  return { bound, differ };
}

/** The initializer of `const it = …`. */
function valueIn(code: string): ts.Expression {
  const file = programOf({ "main.ts": `${code}\nexport {};`, "other.ts": "" }).getSourceFile(
    "/main.ts"
  )!;
  let found: ts.Expression | undefined;
  forEachDescendant(file, (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === "it") found = node.initializer;
  });
  return found!;
}

describe("bindingOf", () => {
  it("is the declaration TypeScript finds, in every kind of scope", () => {
    const { bound, differ } = compared(`
      import d, { a, b as bee, K, type I } from "./other";
      import * as ns from "./other";
      type T = I; interface J extends I { t: T }
      class A<T> extends K implements I {
        x = a;
        static make<U>(u: U): A<U> { return new A<U>(); }
        get y(): T { return this.x as never as T; }
        static { var inBlock = a; inBlock; }
      }
      enum E { One = a, Two = One }
      function outer(a: number, { bee: renamed = a, ...rest }: any, [c] = [a]) {
        var hoisted = later;
        if (a) { let a = 2; const bee = a; a; bee; { var later = a; } }
        for (const a of [bee]) { a; }
        for (let i = 0; i < a; i++) { const a = i; a; }
        for (const k in rest) k;
        try { hoisted; } catch (a) { a; }
        switch (a) { case 1: const inCase = a; break; default: inCase; }
        inner(); function inner() { return a + renamed + c; }
        const self = function self2(): unknown { return self2; }, Klass = class Named { m = Named; };
        label: for (;;) { break label; }
        return { a, bee: a, [bee]: self, Klass };
      }
      function overloaded(a: string): void; function overloaded(a: number): void;
      function overloaded(a: unknown) { overloaded(a as string); }
      type Fn = <a>(x: a) => x is a & T; type M = { [P in keyof I]: P };
      type Q = typeof a; type R = typeof ns.a; let v: E = E.One;
      const arrow = (a = bee) => a, shadowed = (bee: number, x = bee) => { var y = bee; return x + y; };
      ns.a; d(); a; bee; outer; J1; var J1: J;
      export { a as again, outer }; export default arrow;
      declare module "./other" { interface I { more: T } }
    `);
    expect(differ).toEqual([]);
    expect(bound).toEqual(expect.arrayContaining(["a", "bee", "K", "ns", "later", "self2", "P"]));
  });

  it("says nothing of what the file can't tell", () => {
    const { bound, differ } = compared(`
      import { a } from "./other";
      namespace N { export const one = 1; } namespace N { one; }
      enum E { One = 1 } enum E { Two = One }
      type Item<X> = X extends (infer Y)[] ? Y : never;
      globalThing; undefined; N; a.missing;
      class P { constructor(private readonly q: number) {} }
    `);
    expect(differ).toEqual([]);
    for (const name of ["one", "One", "Y", "globalThing", "undefined", "N", "missing"]) {
      expect(bound).not.toContain(name);
    }
  });

  it("says nothing of a script, whose names other files have too", () => {
    const file = ts.createSourceFile("s.ts", "const x = 1; x;", ts.ScriptTarget.ES2022, true);
    const use = (file.statements[1] as ts.ExpressionStatement).expression as ts.Identifier;
    expect(bindingOf(use)).toBeUndefined();
  });
});

describe("isMadeAtRunTime", () => {
  it.each([
    ["function f(p: any) { const it = p; }"],
    ["function f({ a: [q] }: any) { const it = q.x.y; }"],
    ["for (const x of []) { const it = x; }"],
    ["const made = make(1); const it = made.part;"],
    ["const it = new Thing();"],
    ["let later; const it = later;"],
    ["const c = [1].map(f); const { length } = c; const it = length;"],
  ])("%s", (code) => expect(isMadeAtRunTime(valueIn(code))).toBe(true));

  it.each([
    ['import { a } from "./other"; const it = a;'],
    ['import * as ns from "./other"; const it = ns.a;'],
    ['import * as ns from "./other"; const { a } = ns; const it = a;'],
    ['import * as ns from "./other"; const alias = (ns as any)!; const it = alias.a;'],
    ['const ns = await import("./other"); const it = ns.a;'],
    ['const ns = require("./other"); const it = ns.a;'],
    ['import { a } from "./other"; const either = Math ? a : [1]; const it = either;'],
    ["const it = someGlobal;"],
    ["function f() {} const it = f;"],
  ])("not %s", (code) => expect(isMadeAtRunTime(valueIn(code))).toBe(false));
});
