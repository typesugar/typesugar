/** A name asked about at its file stands for what it does at the place that asks. */

import * as ts from "typescript";
import { expect, it } from "vitest";
import { placeOfScope } from "../src/project-checker/one-place.js";

const files: Record<string, string> = {
  "/other.ts": "export class T {} export type U = 1;",
  "/a.ts": `import { T, U as V } from "./other";
export interface X<T> { t: T }
export class Y<V extends T = T> { v?: V; static z: T; m<T>(t: T) { type V = T; const v: V = t; return v; } }
export type Z<X> = X extends infer V ? V : T;
export namespace N { export type T = 2; export const t: T = 2; }
export enum E { T, V = T }
export const t: T = new T(), u: V = 1;
export function f<T>(t: T) { interface V { t: T } return t as T & V; }
type Own = T;`,
  "/b.js": `import { T } from "./other";
/** @template T */
export class X { /** @type {T | undefined} */ t; }
export class Y { /** @type {T | undefined} */ t; }`,
};

it("is the file only where nothing around the place declares the name", () => {
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, types: [] };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    fileExists: (name) => name in files,
    readFile: (name) => files[name],
    getSourceFile: (name, target) =>
      name in files ? ts.createSourceFile(name, files[name], target, true) : undefined,
  };
  const program = ts.createProgram(["/a.ts", "/b.js"], options, host);
  const checker = program.getTypeChecker() as ts.TypeChecker & {
    resolveName(
      name: string,
      location: ts.Node,
      meaning: ts.SymbolFlags,
      excludeGlobals: boolean
    ): ts.Symbol | undefined;
  };
  const places = { file: 0, own: 0 };
  for (const name of ["/a.ts", "/b.js"]) {
    const file = program.getSourceFile(name)!;
    const visit = (node: ts.Node): void => {
      for (const asked of ["T", "U", "V", "X", "Y", "Z", "N", "E", "t", "f", "Own"]) {
        const place = placeOfScope(asked, node);
        places[place === file ? "file" : "own"]++;
        for (const meaning of [ts.SymbolFlags.Type, ts.SymbolFlags.Value]) {
          const at = (where: ts.Node) => checker.resolveName(asked, where, meaning, true);
          if (at(place) !== at(node)) {
            expect.fail(`${asked} at ${ts.SyntaxKind[node.kind]} \`${node.getText()}\` in ${name}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(file, visit);
  }
  expect(places.file).toBeGreaterThan(100);
  expect(places.own).toBeGreaterThan(100);
});
