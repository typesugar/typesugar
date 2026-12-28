/** A declaration file that is parsed when it is read is the file that TypeScript parses at once. */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { scanModule } from "../src/project-checker/import-scan.js";
import { isAlsoGlobal } from "@typesugar/core";
import { createLazyFile, isParsed } from "../src/project-checker/lazy-file.js";
import { placeOfSymbol } from "../src/project-checker/one-place.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const CASES: Record<string, string> = {
  module: `import a, { b as c } from "x"; import * as d from "./y"; import "z"; export {};`,
  reexports: `export * from "a"; export * as ns from "b"; export { c } from "c"; export type { D } from "d"; export type * from "e";`,
  importTypes: `type A = import("a").B; declare const c: typeof import("./c"); export default A;`,
  clauses: `import a, * as b from "x"; import c, { type d as e, type f, default as g, type as h, as as i, type, type as, type type as j, } from "y"; import type k, { l } from "z"; import type { m } from "m"; import type * as n from "n"; import {} from "o"; import type, { p } from "p"; import { "a-b" as q, default as r } from "q";`,
  exportClauses: `export { a, b as c, type d, type e as f, default, default as g, "a-b" as h, i as "c-d", type as type, } from "x"; export * as default from "y"; export * as "e-f" from "z"; export {} from "o"; export type { type } from "t";`,
  deferred: `import defer * as a from "a"; import defer from "b"; import defer, { c } from "c"; import type defer from "d"; import type defer, * as e from "e";`,
  names: `import from from "from"; import type type from "type"; import type { type } from "t"; import type from "u";`,
  members: `export interface I { import(x: string): void; export: 1; module: 2; global: 3; import: 4; from: "no" }`,
  methods: `export declare class C { global(): { a: 1 }; module: { b: 2 }; import(): void }`,
  script: `declare const a: 1; declare module "m" { import x from "y"; import z from "./z"; export = x; } declare module "*.css";`,
  global: `export {}; declare global { interface Window { a: 1 } } declare module "./other" { interface B {} } declare module "pkg" {}`,
  globalInScript: `declare module "m" { global { var g: 1 } module "n" { } } declare global { var h: 2 }`,
  namespaces: `declare namespace N { export const a: 1; namespace M { export type global = { b: 1 } } } declare module O.P { }`,
  umd: `export as namespace Lib; export = Lib; declare namespace Lib { const v: 1 }`,
  umdOnly: `export as namespace Lib; declare const a: 1;`,
  templates:
    "export type A = `a${string}b${`c${number}`}`; import b from 'b'; type C = `${{ a: 1 }['a']}`;",
  aliases: `import a = N.b; export import c = N.d; declare namespace N { const b: 1, d: 2 }`,
  typeofModule: `declare let v: typeof module\n"use strict"\ndeclare module "m" { import x from "y" }\ndeclare let w: 1`,
  require: `import a = require("a"); export import b = require("./b"); import type c = require("c"); import type = require("d"); export = a;`,
  requireOnly: `import a = require("a"); declare const b: 1;`,
  requireInScript: `declare module "m" { import a = require("a"); import b = require("./b"); export = a; }`,
  requireNamespace: `import a = require.b; declare namespace require { const b: 1 }`,
  requireNothing: `import a = require(""); declare const b: 1;`,
  exportsOnly: `declare const a: 1; export { a };`,
  comments: `/* import "no" */ // export {}\n/** import("no") */ declare const a: 1; /// <reference path="no" />`,
  references: `/// <reference types="node" />\n/// <reference path="./a.d.ts" />\n/// <reference lib="dom" />\ndeclare const a: 1;`,
  empty: ``,
  regexLike: `export type A = 1 | 2; export declare const b: number;`,
  emptySpecifier: `import ""; export {};`,
};

type Internal = ts.SourceFile & {
  imports: readonly ts.StringLiteral[];
  moduleAugmentations: readonly (ts.StringLiteral | ts.Identifier)[];
  ambientModuleNames: readonly string[];
  externalModuleIndicator?: unknown;
};

const options: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ES2022,
  types: ["node"],
};

/** A program with `texts` beside the files of the disk; `lazily`: its declaration files are lazy ones. */
function programOf(texts: ReadonlyMap<string, string>, lazily: boolean): ts.Program {
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (name) => texts.has(name) || fileExists(name);
  host.readFile = (name) => texts.get(name) ?? readFile(name);
  host.getSourceFile = (name, parsing, ...rest) => {
    const text = host.readFile(name);
    if (text === undefined) return undefined;
    if (!/\.d\.ts$/.test(name)) return getSourceFile(name, parsing, ...rest);
    const how = typeof parsing === "number" ? { languageVersion: parsing } : parsing;
    return lazily ? createLazyFile(name, text, how, options) : ts.createSourceFile(name, text, how);
  };
  return ts.createProgram([...texts.keys()], options, host);
}

/** What a program reads of a file to load the others. */
const facts = (file: ts.SourceFile) => {
  const { imports, moduleAugmentations, ambientModuleNames } = file as Internal;
  const place = (name: ts.StringLiteral | ts.Identifier) => [
    name.text,
    name.getStart(file),
    name.end,
  ];
  return {
    imports: (imports ?? []).map(place),
    augmentations: (moduleAugmentations ?? []).map(place),
    ambient: ambientModuleNames ?? [],
    isModule: ts.isExternalModule(file),
    references: [file.referencedFiles, file.typeReferenceDirectives, file.libReferenceDirectives],
  };
};

const at = (name: string) =>
  path.join(root, "packages/transformer/tests", `lazy-case-${name}.d.ts`);
const texts = new Map(Object.entries(CASES).map(([name, text]) => [at(name), text]));
const once = programOf(texts, false);
const lazy = programOf(texts, true);

describe("a declaration file parsed when it is read", () => {
  it("makes the same program, from the text alone", () => {
    const names = (program: ts.Program) => program.getSourceFiles().map((f) => f.fileName);
    expect(names(lazy)).toEqual(names(once));
    // The library's, those of `@types/node`, and the cases.
    expect(names(lazy).length).toBeGreaterThan(100);
    expect(lazy.getSourceFiles().filter(isParsed)).toEqual([]);
    for (const file of lazy.getSourceFiles()) {
      expect({ name: file.fileName, ...facts(file) }).toEqual({
        name: file.fileName,
        ...facts(once.getSourceFile(file.fileName)!),
      });
    }
  });

  it("knows the names that each statement imports or exports again", () => {
    const names = (program: ts.Program, name: string) =>
      (program.getSourceFile(name) as Internal).imports.map(({ parent }) => {
        const elements = (of: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[]) =>
          of.map(({ propertyName, name }) => [propertyName?.text, name.text]);
        if (ts.isImportDeclaration(parent)) {
          const { importClause: clause } = parent;
          const bindings = clause?.namedBindings;
          const named =
            bindings &&
            (ts.isNamedImports(bindings) ? elements(bindings.elements) : bindings.name.text);
          return ["import", clause && [clause.name?.text, named]];
        }
        if (!ts.isExportDeclaration(parent)) return ts.SyntaxKind[parent.kind];
        const { exportClause: clause } = parent;
        const named =
          clause && (ts.isNamedExports(clause) ? elements(clause.elements) : clause.name.text);
        return ["export", named];
      });
    for (const file of lazy.getSourceFiles().filter((f) => f.isDeclarationFile)) {
      expect([file.fileName, names(lazy, file.fileName)]).toEqual([
        file.fileName,
        names(once, file.fileName),
      ]);
    }
    expect(names(lazy, at("clauses"))[0]).toEqual(["import", ["a", "b"]]);
    expect(lazy.getSourceFiles().filter(isParsed)).toEqual([]);
  });

  it("knows which of them are global names too", () => {
    for (const file of lazy.getSourceFiles()) {
      const parsed = once.getSourceFile(file.fileName)!;
      expect([file.fileName, isAlsoGlobal(file)]).toEqual([
        file.fileName,
        parsed.statements.some(ts.isNamespaceExportDeclaration),
      ]);
    }
  });

  it("has the syntax tree of the text once that is read", () => {
    const shape = (file: ts.SourceFile) => {
      const found: unknown[] = [file.end, file.nodeCount, file.flags];
      const visit = (node: ts.Node): void => {
        found.push(node.kind, node.pos, node.end);
        ts.forEachChild(node, visit);
      };
      visit(file);
      return found;
    };
    once.getTypeChecker(); // it binds the files, which sets flags of theirs
    for (const name of texts.keys()) {
      const file = lazy.getSourceFile(name)!;
      expect(shape(file), name).toEqual(shape(once.getSourceFile(name)!));
      expect(isParsed(file)).toBe(true);
      for (const statement of file.statements) expect(statement.parent).toBe(file);
      // The nodes that the program had are now those of the tree.
      for (const literal of (file as Internal).imports) {
        expect(literal.getSourceFile()).toBe(file);
      }
    }
  });

  it("gives TypeScript's own checker the same errors", () => {
    const errors = (program: ts.Program) =>
      [...texts.keys()].flatMap((name) =>
        program
          .getSemanticDiagnostics(program.getSourceFile(name))
          .concat(program.getSyntacticDiagnostics(program.getSourceFile(name)))
          .map((d) => [d.file?.fileName, d.start, d.code])
      );
    expect(errors(lazy)).toEqual(errors(once));
  });

  it.each([
    `import a from "a" with { type: "json" };`,
    `import a = require(b);`,
    `export { a`,
    `import a from`,
    `declare const a: 1; }`,
    `export type A = { a: 1;`,
    `import { "," as a, b } from "a";`,
    `export { a as "," } from "a";`,
  ])("is parsed at once if its tokens don't say enough: %s", (text) => {
    expect(scanModule(text)).toBeUndefined();
    const file = createLazyFile("/broken.d.ts", text, { languageVersion: 99 }, options);
    expect(isParsed(file)).toBe(true);
    expect(file.statements.length).toBeGreaterThan(0);
  });
});

it("asks for a name's symbol where any other place would give the same", () => {
  const folder = path.join(root, "packages/transformer/src/project-checker");
  const files = fs.readdirSync(folder).map((f) => path.join(folder, f));
  const text = `import * as ns from "typescript";
import { type Api as Range, startApi } from "./api.js";
import type { Nodes } from "./nodes.js";
export const range = new Range(), range2 = [Range, Nodes, startApi];
export let typed: Range | Nodes | startApi, typed2: Range | Nodes | startApi | typeof Nodes;
export interface A extends Nodes { a: 1 } export class B extends Nodes {} export class C extends Range {}
export class P { constructor(readonly name: string, other: number) { console.log(name, other, this.name); } }
export function f({ a, b: c = 1 }: { a: string; b?: number }, ...rest: ns.Node[]) {
  let a2 = a; { const a2 = c; console.log(a2, { a2 }); }
  for (const kind of rest) if (ns.isIdentifier(kind)) console.log(kind.text, ns.SyntaxKind.Identifier, ns["isBlock"]);
  type T = ns.Block; return [a2, rest as T[], ns.isIdentifier] as const;
}
namespace N { export const inside = 1; export const again = inside; }
export { f as g, N }; export default P;
`;
  const extra = path.join(folder, "one-place-case.ts");
  const program = programOf(
    new Map([[extra, text], ...files.map((f) => [f, fs.readFileSync(f, "utf8")] as const)]),
    false
  );
  const checker = program.getTypeChecker();
  const { statements } = program.getSourceFile(extra)!;
  const [value] = statements.filter(ts.isVariableStatement)[0].declarationList.declarations;
  const global = checker.getSymbolAtLocation((value.initializer as ts.NewExpression).expression);
  expect(global?.valueDeclaration?.getSourceFile().fileName).toMatch(/lib\.dom\.d\.ts$/);
  let moved = 0;
  for (const name of [extra, ...files]) {
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        const place = placeOfSymbol(node);
        if (place !== node) {
          moved++;
          const [here, there] = [node, place].map((n) => checker.getSymbolAtLocation(n));
          const where = `${path.basename(name)}:${node.getStart()} ${node.getText()}`;
          expect(there === here, where).toBe(true);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(program.getSourceFile(name)!);
  }
  expect(moved).toBeGreaterThan(3000);
});
