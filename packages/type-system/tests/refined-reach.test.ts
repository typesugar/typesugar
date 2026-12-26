/**
 * Which files the check of the ways into a refined type looks at: those that can have a refined
 * value from what they import, and not every one that imports a module with a brand in it.
 */

import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { canHoldRefined } from "../src/refined-reach.js";

const BRANDED = `
declare const __refined__: unique symbol;
export type Refined<Base, Brand> = Base & { readonly [__refined__]: Brand };
export type Positive = Refined<number, "Positive">;
interface Parser { parse(text: string): Positive }
declare const parser: Parser;
declare function make(): { readonly parser: typeof parser };
export interface Kind<F, A> { readonly of: F; readonly to: A }
export declare const plain: Kind<string, number>;
export { make as maker, parser, plain as other };
`;

/** The files of a program that can have a refined value. */
function reaching(
  files: Record<string, string>,
  more: ts.CompilerOptions = {},
  /** Told of each declaration file whose statements are read. */
  onRead: (file: ts.SourceFile) => void = () => {}
): string[] {
  const texts = new Map(
    Object.entries({ "branded.d.ts": BRANDED, ...files }).map(([name, text]) => [`/${name}`, text])
  );
  const options: ts.CompilerOptions = {
    allowJs: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    types: [],
    ...more,
  };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    fileExists: (name) => texts.has(name),
    readFile: (name) => texts.get(name),
    directoryExists: () => true,
    getDirectories: () => [],
    getSourceFile: (name, target) =>
      texts.has(name) ? ts.createSourceFile(name, texts.get(name)!, target, true) : undefined,
  };
  const program = ts.createProgram([...texts.keys()], options, host);
  for (const file of program.getSourceFiles().filter((f) => f.isDeclarationFile)) {
    const { statements } = file;
    Object.defineProperty(file, "statements", { get: () => (onRead(file), statements) });
  }
  return Object.keys(files).filter((name) =>
    canHoldRefined(program, program.getSourceFile(`/${name}`)!)
  );
}

describe("a file that imports a module with a brand", () => {
  it.each([
    [`import type { Positive } from "./branded";`],
    [`import { maker } from "./branded";`],
    [`import { parser as p } from "./branded";`],
    [`import { other, type Refined } from "./branded";`],
    [`export { maker as plain } from "./branded";`],
    [`export * from "./branded";`],
    [`export * as all from "./branded";`],
    [`import * as all from "./branded";`],
    [`import all from "./branded";`],
    [`import { default as all } from "./branded";`],
    [`export type P = import("./branded").Positive;`],
    [`export type P = typeof import("./branded");`],
    [`export const all = import("./branded");`],
    [`import all = require("./branded"); export { all };`],
  ])("can have a refined value: %s", (text) => {
    expect(reaching({ "a.ts": text })).toEqual(["a.ts"]);
  });

  it.each([
    [`import type { Kind } from "./branded";`],
    [`import { plain, other as o } from "./branded";`],
    [`export { other as maker } from "./branded";`],
    [`import "./branded";`],
    [`export type K = import("./branded").Kind<string, number>;`],
  ])("has none from the rest of it: %s", (text) => {
    expect(reaching({ "a.ts": text, "b.ts": `import * as a from "./a";` })).toEqual([]);
  });

  it("has what the files between them have", () => {
    const files = {
      "a.ts": `import type { Positive } from "./branded"; export declare const p: Positive;`,
      "b.ts": `import type { Kind } from "./branded"; export { p } from "./a";`,
      "c.ts": `import { p } from "./b";`,
      "d.ts": `import type { Kind } from "./branded"; export type K = Kind<1, 2>;`,
      "e.ts": `import type { K } from "./d";`,
    };
    expect(reaching(files)).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("has it by any way of naming what a file between them has", () => {
    const between = `import { parser as from, plain } from "./branded";
export { from as to, plain }; export * as all from "./branded"; export default from;
export class Reader { read = () => from.parse("1") } export interface Clean { a: 1 }
export interface Merged {} export interface Merged { readonly by: Reader }`;
    const reaches = (text: string) =>
      reaching({ "between.ts": between, "a.ts": text }).includes("a.ts");
    for (const name of ["to", "all", "default", "Reader", "Merged"]) {
      expect([name, reaches(`import { ${name} as x } from "./between";`)]).toEqual([name, true]);
    }
    for (const name of ["plain", "Clean"]) {
      expect([name, reaches(`import { ${name} as x } from "./between";`)]).toEqual([name, false]);
    }
    expect(reaches(`export * from "./between";`)).toBe(true);
    expect(reaches(`import * as x from "./between";`)).toBe(true);
  });

  it("has it from files that import each other", () => {
    const files = {
      "a.ts": `import { b } from "./b"; export const a = () => b; export const one = 1;`,
      "b.ts": `import { a } from "./a"; import { maker } from "./branded"; export const b = () => [a, maker];`,
      "c.ts": `import { a } from "./a";`,
      "d.ts": `import { one } from "./a";`,
    };
    expect(reaching(files)).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("has all of a module that says what it exports with `export =`", () => {
    const files = {
      "all.d.ts": `import { maker } from "./branded"; declare namespace all { const a: 1; const made: typeof maker } export = all;`,
      "a.ts": `import { a } from "./all";`,
    };
    expect(reaching(files)).toEqual(["all.d.ts", "a.ts"]);
  });

  it("has one of a module that a script declares", () => {
    const files = {
      "script.d.ts": `declare module "made" { import { Positive } from "branded"; export const p: Positive }
declare module "branded" { export type Positive = { readonly __refined__: 1 } }`,
      "a.ts": `import { p } from "made";`,
    };
    expect(reaching(files)).toEqual(["script.d.ts", "a.ts"]);
  });

  it("has none from a file that has only the rest", () => {
    const files = {
      "between.d.ts": `import type { Kind } from "./branded"; export type K = Kind<1, 2>;`,
      "a.ts": `import type { K } from "./between";`,
    };
    expect(reaching(files)).toEqual([]);
  });
});

describe("a module with a brand", () => {
  const reader = `import type { Extra } from "./own";`;
  const own = (text: string) =>
    reaching({ "own.ts": `declare const __refined__: unique symbol;\n${text}`, "a.ts": reader });
  const POSITIVE = `type Positive = number & { readonly [__refined__]: 1 };`;

  it("gives a refined value by an export whose type comes from its code", () => {
    const value = `${POSITIVE} declare function make(): Positive;`;
    expect(own(`${value} const made = make(); export type Extra = typeof made;`)).toContain("a.ts");
    expect(own(`${value} export function Extra() {} Extra.made = make();`)).toContain("a.ts");
    expect(own(`${value} const { x: [Extra] } = { x: [make()] }; export { Extra };`)).toContain(
      "a.ts"
    );
    expect(own(`${value} export type Extra = 1;`)).toEqual(["own.ts"]);
  });

  it("gives none by an export that has nothing of what it imports", () => {
    const text = `import { Positive } from "./branded"; export type Extra = 1;`;
    expect(own(text)).toEqual(["own.ts"]);
  });

  it("gives one by what another file adds to it", () => {
    const files = {
      "own.ts": `declare const __refined__: unique symbol; export interface Extra {}`,
      "adds.ts": `import type { Positive } from "./branded";
declare module "./own" { interface Extra { positive: Positive } }`,
      "a.ts": reader,
    };
    expect(reaching(files)).toEqual(["own.ts", "adds.ts", "a.ts"]);
  });

  it("gives one by what another file adds to it from its own names", () => {
    const files = {
      "own.ts": `declare const __refined__: unique symbol; ${POSITIVE} export interface Extra {}`,
      "adds.ts": `export {}; declare module "./own" { interface Extra { positive: Positive } }`,
      "a.ts": reader,
    };
    expect(reaching(files)).toEqual(["own.ts", "adds.ts", "a.ts"]);
  });

  it.each([
    [`export * from "./own";`],
    [`export { Extra } from "./own";`],
    [`import { Extra } from "./own"; export { Extra };`],
    [`import { Extra } from "./own"; export default Extra;`],
    [`import * as own from "./own"; export import Extra = own.Extra;`],
    [`export * from "./between";`],
    [`import * as own from "./own"; export namespace N { export import Extra = own.Extra; }`],
    [`import * as own from "./own"; export namespace N.M { export import Extra = own.Extra; }`],
    [
      `import * as own from "./own"; declare namespace N { export import Extra = own.Extra; } export = N;`,
    ],
    [
      `import { Extra as E } from "./own"; declare namespace N { export { E as Extra }; } export = N;`,
    ],
  ])("gives one by what is added to a module that exports it again: %s", (text) => {
    const files = {
      "own.ts": `export interface Extra {} export declare function take(extra: Extra): void;`,
      "between.ts": `export * from "./own";`,
      "index.ts": text,
      "adds.ts": `import type { Positive } from "./branded";
declare module "./index" { interface Extra { positive: Positive } }`,
      "a.ts": `import { take } from "./own";`,
    };
    expect(reaching(files)).toEqual(expect.arrayContaining(["own.ts", "index.ts", "a.ts"]));
  });

  it.each([
    [`import { Extra } from "./own"; export { Extra };`],
    [`import { Extra } from "./own";\nexport type { Extra as Other };`],
    [`import { Extra } from "./own"; export { /* } */ Extra as default };`],
    [`import { Extra } from "./own"; export/**/{ Extra };`],
    [`import { Extra } from "./own"; declare namespace N { export { Extra }; } export { N };`],
    [`import { Extra } from "./own"; declare const x: Extra; export default Extra;`],
    [`import { Extra } from "./own"; export = Extra;`],
    [`import * as own from "./own"; export import Extra = own.Extra;`],
    [`import * as own from "./own"; import É = own.Extra; export { É };`],
    [
      `import * as own from "./own"; declare namespace N { export import E = own.Extra; } export { N };`,
    ],
    [`/**\n * To export it.\n */ export { Extra }; import { Extra } from "./own";`],
    [`export * from "./own";`],
    [`export type { Extra } from "./own";`],
    [`import { Extra } from "./own"; /** We export { it's here */ export { Extra }; export { m };`],
    [`import { Extra } from "./own"; type S = "export {"; export { Extra }; export { m };`],
    [`import { Extra } from "./own"; import\n  * as all from "./more"; export { Extra };`],
    [`import * as own from "./own"; import${" ".repeat(300)}E = own.Extra; export { E };`],
  ])("gives one by what is added to a declaration file that does: %s", (text) => {
    const files = {
      "own.ts": `export interface Extra {} export declare function take(extra: Extra): void;`,
      "index.d.ts": text,
      "adds.ts": `import type { Positive } from "./branded";
declare module "./index" { interface Extra { positive: Positive } }`,
      "a.ts": `import { take } from "./own";`,
    };
    expect(reaching(files)).toEqual(expect.arrayContaining(["own.ts", "a.ts"]));
  });

  it("doesn't parse a declaration file to see that it exports nothing again", () => {
    const files = {
      "own.ts": `export interface Extra {}`,
      "index.d.ts": `import { Extra } from "./own";
/**
 * To export { Extra } would be another thing.
 */
export declare const extra: Extra;
export interface Kind<A> { readonly of: A }
/**
 * export { Extra };
 */
export type K<A> = Kind<A>;
export {
  /** With a brace: }. */
  extra as e,
};
export * from "./more";`,
      "more.d.ts": `export {};`,
      "adds.ts": `declare module "./index" { interface Other { more: 1 } } export {};`,
      "a.ts": `import type { Positive } from "./branded";`,
    };
    const parsed: string[] = [];
    expect(reaching(files, {}, (file) => parsed.push(file.fileName))).toEqual(["a.ts"]);
    expect(parsed).not.toContain("/index.d.ts");
  });

  it("gives none to what a module that is added to only uses", () => {
    const files = {
      "own.ts": `export interface Extra {}`,
      "index.ts": `import { Extra } from "./own"; export const extra: Extra = {}; export { extra as e };`,
      "adds.ts": `import type { Positive } from "./branded";
declare module "./index" { interface Other { positive: Positive } }`,
      "a.ts": `import { Extra } from "./own";`,
    };
    expect(reaching(files)).toEqual(["index.ts", "adds.ts"]);
  });

  it("gives one to JSX by what is added to its runtime", () => {
    const files = {
      "node_modules/mini/jsx-runtime.d.ts": `export namespace JSX { interface IntrinsicElements {} }`,
      "adds.ts": `import type { Positive } from "./branded";
declare module "mini/jsx-runtime" { namespace JSX { interface IntrinsicElements { money: { amount: Positive } } } }`,
      "page.tsx": `export const page = (s: string) => <money amount={JSON.parse(s)} />;`,
      "plain.ts": `export const plain = 1;`,
    };
    const options = { jsx: ts.JsxEmit.ReactJSX, jsxImportSource: "mini" };
    expect(reaching(files, options).slice(1)).toEqual(["adds.ts", "page.tsx"]);
  });

  it("gives one by any export in JavaScript, whose types are in comments", () => {
    const text = `/** @type {{ __refined__: 1 }} */ export const x = f(); export const Extra = 1;`;
    expect(reaching({ "own.js": text, "a.ts": reader })).toEqual(["own.js", "a.ts"]);
  });

  it("isn't one that only has the name in a comment", () => {
    const comment = (text: string) =>
      reaching({
        "own.d.ts": `${text}\nexport type Extra = 1;`,
        "a.ts": `import * as own from "./own";`,
      });
    expect(comment("/**\n * `[__refined__]` is the brand.\n */")).toEqual([]);
    expect(comment("  // __refined__")).toEqual([]);
    expect(comment("/**\n * The brand:\n */ type B = { __refined__: 1 };")).toHaveLength(2);
    expect(comment("/**\n * The brand:\n * it is */ type B = { __refined__: 1 };")).toHaveLength(2);
    expect(comment("/** */ type B = { __refined__: 1 };")).toHaveLength(2);
  });

  it("gives one to every file by a global declaration", () => {
    const files = {
      "a.ts": `import type { Positive } from "./branded"; declare global { const p: Positive }`,
      "b.ts": `export {};`,
    };
    expect(reaching(files)).toEqual(["a.ts", "b.ts"]);
  });
});
