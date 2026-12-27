/**
 * `value.f()` where `value` fits the first parameter of `f` by its members: `f` takes an `Iterable<A>`,
 * and the value is an instance of a class that can be iterated. Each was left as written, with TS2339.
 */

import { afterAll, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";

import "@typesugar/macros";

import { transformCode } from "../src/transform.js";

const EXT = `
export class Bag<T> {
  constructor(private readonly items: readonly T[]) {}
  [Symbol.iterator](): Iterator<T> { return this.items[Symbol.iterator](); }
  own(): string { return "own"; }
}
export class Words extends Bag<string> {}
export function first<A>(self: Iterable<A>): A { for (const a of self) return a; throw new Error("empty"); }
export function has<S, A>(self: S & Iterable<A>, a: A): boolean { return [...self].includes(a); }
export function own<A>(self: Iterable<A>): string { return "extension"; }
export function longest<A extends string>(self: Iterable<A>): number { return Math.max(...[...self].map((a) => a.length)); }
export function getOrElse<K, V>(self: ReadonlyMap<K, V>, key: K, other: V): V { return self.get(key) ?? other; }
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iterable-receivers-"));
afterAll(() => fs.rmSync(dir, { recursive: true }));

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS,
  strict: true,
  types: [],
};

function transform(expression: string): { code: string; errors: string[] } {
  const fileName = path.join(dir, "main.ts");
  const main = `import { Bag, Words, first, getOrElse, has, longest, own } from "./ext";
export const out = ${expression};
`;
  fs.writeFileSync(path.join(dir, "ext.ts"), EXT);
  fs.writeFileSync(fileName, main);
  const program = ts.createProgram([fileName], options);
  const { code, diagnostics } = transformCode(main, { fileName, program });
  return { code, errors: diagnostics.map((d) => d.message) };
}

function valueOf(code: string): unknown {
  const load = (text: string, imported: object): Record<string, unknown> => {
    const { outputText } = ts.transpileModule(text, { compilerOptions: options });
    const exports = {};
    new Function("exports", "require", outputText)(exports, () => imported);
    return exports;
  };
  return load(code, load(EXT, {})).out;
}

it.each([
  ["new Bag([1, 2]).first()", 1],
  ["new Words([`a`, `bcd`]).longest()", 3],
  ["new Bag([1, 2]).has(2)", true],
  ["[3, 1].first()", 3],
  ["[3, 1].has(1)", true],
  ['"abc".first()', "a"],
  ['new Set(["a"]).longest()', 1],
  ['new Map([["a", 1]]).getOrElse("b", 2)', 2],
  ["new Bag([new Bag([5])]).first().first()", 5],
  // A method of the value's own comes first.
  ["new Bag([1]).own()", "own"],
])("%s", (expression, value) => {
  const { code, errors } = transform(expression);
  expect(errors).toEqual([]);
  expect(valueOf(code), code).toEqual(value);
});

it.each(["new Bag([1]).longest()", "({ size: 1 }).first()", "(5).first()"])(
  "not for a value that doesn't fit: %s",
  (expression) => {
    expect(transform(expression).code).toContain(expression);
  }
);
