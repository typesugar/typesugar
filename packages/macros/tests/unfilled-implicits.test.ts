import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { unfilledImplicitCallee, valueParameters } from "../src/implicit-params.js";
import { mayRunImplicit, programHasImplicits } from "../src/unfilled-implicits.js";

function programOf(files: Record<string, string>): ts.Program {
  const options: ts.CompilerOptions = {
    noLib: true,
    allowJs: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const host = ts.createCompilerHost(options);
  host.getCurrentDirectory = () => "/";
  host.getSourceFile = (name, target) => {
    const text = files[name.slice(1)];
    return text === undefined ? undefined : ts.createSourceFile(name, text, target, true);
  };
  host.fileExists = (name) => name.slice(1) in files;
  return ts.createProgram(
    Object.keys(files).map((f) => `/${f}`),
    options,
    host
  );
}

function has(files: Record<string, string>): boolean {
  const program = programOf(files);
  return programHasImplicits({ program, typeChecker: program.getTypeChecker() });
}

const SUGAR = `declare module "typesugar" {
  export function implicit<T>(): T;
  export type Implicit<S> = S;
}`;

describe("programHasImplicits", () => {
  it.each([
    ["a default", `import { implicit } from "typesugar"; function f(x = implicit()) {}`],
    ["under another name", `import { implicit as i } from "typesugar"; const f = (x = i()) => x;`],
    ["in a namespace", `import * as t from "typesugar"; class A { m(x = t.implicit()) {} }`],
    ["in a pattern", `import { implicit } from "typesugar"; function f({ S = implicit() }) {}`],
    [
      "part of a default",
      `import { implicit } from "typesugar"; function f(x = 1 ?? implicit()) {}`,
    ],
  ])("%s", (_what, code) => expect(has({ "sugar.d.ts": SUGAR, "a.ts": code })).toBe(true));

  it("called by a function of another file", () => {
    const files = {
      "sugar.d.ts": SUGAR,
      "help.ts": `import { implicit } from "typesugar"; export const need = () => [implicit()];`,
      "a.ts": `import { need } from "./help"; export function f(x = need()) {}`,
    };
    expect(has(files)).toBe(true);
  });

  it("under a name that a package's declarations give it", () => {
    const files = {
      "sugar.d.ts": SUGAR,
      "lib.d.ts": `export { implicit as given } from "typesugar";`,
      "a.ts": `import { given } from "./lib"; export function f(x = given()) {}`,
    };
    expect(has(files)).toBe(true);
  });

  // A package's functions have no defaults in its declarations: the type says it there.
  it.each([
    ["", `import type { Implicit } from "typesugar"; declare function f(S?: Implicit<{}>): 1;`],
    [
      "another name",
      `import { Implicit as I } from "typesugar"; declare function f(S?: I<{}>): 1;`,
    ],
    ["a union", `declare function f(S: import("typesugar").Implicit<{}> | undefined, a: 1): 1;`],
    ["an alias", `type A = import("typesugar").Implicit<{}>; declare function f(S: A | null): 1;`],
  ])("by its type in a declaration file: %s", (_what, code) =>
    expect(has({ "sugar.d.ts": SUGAR, "lib.d.ts": `${code} export {};` })).toBe(true)
  );

  it("by a name that another package gives the type", () => {
    const files = {
      "sugar.d.ts": SUGAR,
      "given.d.ts": `export type { Implicit as Given } from "typesugar";`,
      "again.d.ts": `export * from "./given";`,
      "lib.d.ts": `import type { Given } from "./again"; export declare function f(S?: Given<{}>): 1;`,
    };
    expect(has(files)).toBe(true);
  });

  it("by a global name of the type, which needs no import", () => {
    const files = {
      "sugar.d.ts": SUGAR,
      "globals.d.ts": `import type { Implicit } from "typesugar"; declare global { type Given<T> = Implicit<T> }`,
      "lib.d.ts": `export declare function f(S?: Given<{}>): 1;`,
    };
    expect(has(files)).toBe(true);
  });

  it("asks nothing about a declaration file that can't have one", () => {
    const program = programOf({
      // Not SUGAR, a script: what that declares, every file has without an import.
      "sugar.d.ts": `export declare function implicit<T>(): T; export type Implicit<S> = S;`,
      "other.d.ts": `export interface Other<A> { a: A } export declare function f(o: Other<1>): 1;`,
      "a.ts": `import { f } from "./other"; f({ a: 1 });`,
    });
    const typeChecker = program.getTypeChecker();
    const asked = vi.spyOn(typeChecker, "getSymbolAtLocation");
    expect(programHasImplicits({ program, typeChecker })).toBe(false);
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    ["another type of the name", `interface Implicit<S> {} function f(S?: Implicit<{}>) {}`],
    ["none", `function f(x = g()) {} function g() { return 1; }`],
    ["the name only", `// implicit()\nfunction f(implicit = 1) {}`],
    ["a call that isn't a default", `import { implicit } from "typesugar"; const x = implicit();`],
    [
      "another function of the name",
      `function implicit() { return 1; } function f(x = implicit()) {}`,
    ],
  ])("not %s", (_what, code) => expect(has({ "sugar.d.ts": SUGAR, "a.ts": code })).toBe(false));
});

describe("unfilledImplicitCallee", () => {
  const callee = (files: Record<string, string>, text: string) => {
    const program = programOf({ "sugar.d.ts": SUGAR, ...files, "main.ts": text });
    const last = program.getSourceFile("/main.ts")!.statements.at(-1) as ts.ExpressionStatement;
    return unfilledImplicitCallee(
      { program, typeChecker: program.getTypeChecker() },
      last.expression as ts.CallExpression
    );
  };

  it("names a function of a file that has `implicit` only by another name", () => {
    const files = {
      "given.ts": `export { implicit as given } from "typesugar";`,
      "sort.ts": `import { given } from "./given"; export function sort(xs: 1, o = given()) {}`,
    };
    const from = `import { sort } from "./sort";`;
    expect(callee(files, `${from} sort(1);`)).toBe("sort()");
    expect(callee(files, `${from} sort(1, 2);`)).toBeUndefined();
  });

  it("names a function of a declaration file by the type of its parameter", () => {
    const sort = (type: string) => ({
      "sort.d.ts": `export declare function sort(xs: 1, o?: ${type}): void;`,
    });
    const code = `import { sort } from "./sort"; sort(1);`;
    expect(callee(sort("unknown"), code)).toBeUndefined();
    expect(callee(sort(`import("typesugar").Implicit<{}>`), code)).toBe("sort()");
  });
});

describe("valueParameters", () => {
  it.each([
    ["/** @type {function(string, number): number} */ const f = null;"],
    ["/** @callback F\n * @this {Date}\n * @param {string} a */\n/** @type {F} */ const f = null;"],
    ["/** @overload\n * @param {number} o.x\n * @returns {void} */\nfunction f() {}"],
  ])("gives none for a signature in a comment, which may have no names: %s", (text) => {
    const program = programOf({ "a.js": `${text}\nf(1);` });
    const call = program.getSourceFile("/a.js")!.statements.at(-1) as ts.ExpressionStatement;
    const checker = program.getTypeChecker();
    const signature = checker.getResolvedSignature(call.expression as ts.CallExpression)!;
    expect(signature.declaration!.parameters.length).toBeGreaterThan(0);
    expect(valueParameters(signature.declaration as ts.SignatureDeclaration)).toEqual([]);
    expect(mayRunImplicit(checker, signature)).toBe(false);
  });
});
