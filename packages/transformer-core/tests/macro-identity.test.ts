/**
 * Module-qualified macro identity during resolution (PEP-060 item 8).
 *
 * Two packages register an expression macro with the same name (here
 * `@typesugar/validate`'s and `@typesugar/testing`'s `assert`). The macro that
 * expands is the one the user's import declares — via the checker (named,
 * aliased and namespace imports) and via the import-literal fallback used for
 * synthetic / detached nodes — never whichever package registered first.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import * as ts from "typescript";
import { globalRegistry, defineExpressionMacro, defineDeriveMacro } from "@typesugar/core";
import type { MacroDefinition } from "@typesugar/core";
import {
  resolveModuleSpecifier,
  fallbackNameLookupWithImports,
  resolveSymbolToMacro,
  resolveMacroFromSymbol,
  lookupMacroByName,
} from "../src/import-resolution.js";

function buildProgram(files: Record<string, string>) {
  const cache = new Map<string, ts.SourceFile>();
  const host: ts.CompilerHost = {
    getSourceFile(fileName, lv) {
      const hit = cache.get(fileName);
      if (hit) return hit;
      const text = files[fileName];
      if (text === undefined) return undefined;
      const sf = ts.createSourceFile(fileName, text, lv, true);
      cache.set(fileName, sf);
      return sf;
    },
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => f in files,
    readFile: (f) => files[f],
    directoryExists: () => true,
    getDirectories: () => [],
  };
  const program = ts.createProgram({
    rootNames: Object.keys(files),
    options: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noLib: true,
      skipLibCheck: true,
    },
    host,
  });
  return { program, checker: program.getTypeChecker() };
}

/** The callee node of the first call in `sf` whose text is `calleeText`. */
function callee(sf: ts.SourceFile, calleeText: string): ts.Node {
  let found: ts.Node | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n) && n.expression.getText(sf) === calleeText) {
      found = n.expression;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!found) throw new Error(`no call to ${calleeText}`);
  return found;
}

const expand = (_c: unknown, call: ts.CallExpression) => call;
const vAssert = defineExpressionMacro({
  name: "assert",
  module: "@typesugar/validate",
  description: "validate assert",
  expand,
});
const tAssert = defineExpressionMacro({
  name: "assert",
  module: "@typesugar/testing",
  description: "testing assert",
  expand,
});

const DECLS = {
  "/proj/node_modules/@typesugar/validate/index.d.ts": `export declare function assert<T>(): (v: unknown) => T;\nexport declare function is<T>(): (v: unknown) => v is T;\nexport interface Checker { assert(v: unknown): boolean; readonly is: { assert: (v: unknown) => boolean } }\nexport declare const checks: { assert(v: unknown): boolean };\nexport declare class Suite { static assert(v: unknown): boolean }\nexport declare namespace Checks { function assert(v: unknown): boolean }\n`,
  "/proj/node_modules/@typesugar/testing/index.d.ts": `export declare function assert(c: boolean): void;\n`,
};

function resolveAt(
  src: string,
  calleeText: string,
  macroName: string
): MacroDefinition | undefined {
  const { program, checker } = buildProgram({ "/proj/main.ts": src, ...DECLS });
  const sf = program.getSourceFile("/proj/main.ts")!;
  return resolveMacroFromSymbol(
    checker,
    sf,
    new Map(),
    callee(sf, calleeText),
    macroName,
    "expression",
    undefined,
    program
  );
}

for (const [label, order] of [
  ["validate registered first", [vAssert, tAssert]],
  ["testing registered first", [tAssert, vAssert]],
] as const) {
  describe(`two modules' \`assert\` (${label})`, () => {
    beforeEach(() => {
      globalRegistry.clear();
      for (const m of order) globalRegistry.register(m);
    });

    it("a named import resolves to its own module's macro", () => {
      expect(
        resolveAt(
          `import { assert } from "@typesugar/testing";\nassert(true);\n`,
          "assert",
          "assert"
        )
      ).toBe(tAssert);
      expect(
        resolveAt(
          `import { assert } from "@typesugar/validate";\nassert<number>();\n`,
          "assert",
          "assert"
        )
      ).toBe(vAssert);
    });

    it("one file importing both (alias + namespace) resolves each to its own module", () => {
      const src =
        `import { assert } from "@typesugar/testing";\n` +
        `import { assert as check } from "@typesugar/validate";\n` +
        `import * as v from "@typesugar/validate";\n` +
        `assert(true);\ncheck<number>();\nv.assert<string>();\n`;
      expect(resolveAt(src, "assert", "assert")).toBe(tAssert);
      expect(resolveAt(src, "check", "check")).toBe(vAssert);
      expect(resolveAt(src, "v.assert", "assert")).toBe(vAssert);
    });

    it("the import-literal fallback (synthetic/detached nodes) picks by the import, alias included", () => {
      const sf = (text: string) =>
        ts.createSourceFile("/proj/x.ts", text, ts.ScriptTarget.Latest, true);
      expect(
        fallbackNameLookupWithImports(
          sf(`import { assert } from "@typesugar/testing";`),
          "assert",
          "expression"
        )
      ).toBe(tAssert);
      expect(
        fallbackNameLookupWithImports(
          sf(`import { assert } from "@typesugar/validate";`),
          "assert",
          "expression"
        )
      ).toBe(vAssert);
      expect(
        fallbackNameLookupWithImports(
          sf(`import { assert as check } from "@typesugar/validate";`),
          "check",
          "expression"
        )
      ).toBe(vAssert);
      // Imported from neither: no module-qualified macro applies.
      expect(
        fallbackNameLookupWithImports(sf(`const x = 1;`), "assert", "expression")
      ).toBeUndefined();
    });

    it("the `typesugar` family wildcard cannot pick one of two specific packages", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        // A file name per order: the warning is printed once per (file, name, kind).
        const sf = ts.createSourceFile(
          `/proj/umbrella-${order[0].module!.split("/")[1]}-first.ts`,
          `import { assert } from "typesugar";`,
          ts.ScriptTarget.Latest,
          true
        );
        expect(fallbackNameLookupWithImports(sf, "assert", "expression")).toBeUndefined();
        expect(warn.mock.calls.flat().join("\n")).toMatch(
          /'assert'.*@typesugar\/validate.*@typesugar\/testing|'assert'.*@typesugar\/testing.*@typesugar\/validate/s
        );
      } finally {
        warn.mockRestore();
      }
    });

    it("resolveSymbolToMacro: the declaring module wins even through the umbrella", () => {
      // `typesugar` re-exports validate's assert: the declaration lives in
      // @typesugar/validate, so that is the macro — not testing's, which the
      // `typesugar` wildcard would also match.
      const { program, checker } = buildProgram({
        "/proj/main.ts": `import { assert } from "typesugar";\nassert<number>();\n`,
        "/proj/node_modules/typesugar/index.d.ts": `export { assert } from "@typesugar/validate";\n`,
        ...DECLS,
      });
      const sf = program.getSourceFile("/proj/main.ts")!;
      const sym = checker.getSymbolAtLocation(callee(sf, "assert"))!;
      expect(resolveSymbolToMacro(checker, sf, sym, "assert", "expression")).toBe(vAssert);
    });
  });
}

describe("only what a macro package exports is its macro, not all that has the name", () => {
  beforeEach(() => {
    globalRegistry.clear();
    globalRegistry.register(vAssert);
  });

  it.each([
    ["a method of an interface", "Checker", "Checker"],
    ["a function in a property", "Checker", 'Checker["is"]'],
    ["a method of an object", "checks", "typeof checks"],
    ["a static method", "Suite", "typeof Suite"],
    ["a function in a namespace", "Checks", "typeof Checks"],
    ["a property of a mapped type", "Checker", '{ [K in "assert"]: (v: unknown) => boolean }'],
    ["a property of a value without a type", "Checker", "any"],
  ])("%s", (_what, name, type) => {
    const src = (imports: string) =>
      `import { ${imports} } from "@typesugar/validate";\ndeclare const x: ${type};\nx.assert(1);\n`;
    expect(resolveAt(src(name), "x.assert", "assert")).toBeUndefined();
    expect(resolveAt(src(`${name}, assert`), "x.assert", "assert")).toBeUndefined();
  });

  it("a member of a value that a macro made", () => {
    const { program, checker } = buildProgram({
      "/proj/main.ts": `import { assert } from "@typesugar/validate";\n`,
      ...DECLS,
    });
    const sf = program.getSourceFile("/proj/main.ts")!;
    const resolve = (node: ts.Expression) =>
      resolveMacroFromSymbol(
        checker,
        sf,
        new Map(),
        node,
        "assert",
        "expression",
        undefined,
        program
      );
    const name = ts.factory.createIdentifier("assert");
    expect(resolve(name)).toBe(vAssert);
    const x = ts.factory.createIdentifier("x");
    expect(resolve(ts.factory.createPropertyAccessExpression(x, name))).toBeUndefined();
  });
});

describe("what a macro package exports, however it declares it", () => {
  const macro = (name: string) =>
    defineExpressionMacro({ name, module: "@typesugar/settings", description: name, expand });
  const when = macro("settings.when");
  const shout = macro("shout");
  const settings = (declarations: string, main: string, calleeText: string) => {
    const { program, checker } = buildProgram({
      "/proj/node_modules/@typesugar/settings/index.d.ts": declarations,
      "/proj/main.ts": main,
    });
    const node = callee(program.getSourceFile("/proj/main.ts")!, calleeText);
    const name = ts.isPropertyAccessExpression(node) ? node.name.text : node.getText();
    const file = node.getSourceFile();
    const seen: string[] = [];
    const found = resolveMacroFromSymbol(
      checker,
      file,
      new Map(),
      node,
      name,
      "expression",
      (symbol) => seen.push(symbol.name),
      program
    );
    return { found, seen };
  };

  beforeEach(() => {
    globalRegistry.clear();
    globalRegistry.register(when);
    globalRegistry.register(shout);
  });

  const OBJECT = `export interface Settings { when(c: string): void }\nexport declare const settings: Settings;\n`;
  const EXPORTED_AS = `export interface Settings { when(c: string): void }\ndeclare const s: Settings;\nexport { s as settings };\n`;

  it.each([
    ["by name", `import { settings } from "@typesugar/settings"; settings.when("a");`, when],
    ["renamed", `import { settings as s } from "@typesugar/settings"; s.when("a");`, when],
    ["not a namespace", `import * as n from "@typesugar/settings"; n.when("a");`, undefined],
    [
      "not another object of its type",
      `import type { Settings } from "@typesugar/settings"; declare const settings: Settings; settings.when("a");`,
      undefined,
    ],
  ])("a member of an exported object, registered by both names: %s", (_what, main, expected) => {
    const calleeText = /(\w+\.when)\(/.exec(main)![1];
    for (const declarations of [OBJECT, EXPORTED_AS]) {
      const { found, seen } = settings(declarations, main, calleeText);
      expect(found).toBe(expected);
      if (found) expect(seen).toEqual([calleeText.split(".")[0]]);
    }
  });

  it.each([
    ["in its type", `export declare const settings: { when(c: string): void };`],
    ["in its value", `export const settings = { when(c: string): void {} } as const;`],
  ])("the member of an object that has another name here, written %s", (_what, declarations) => {
    const main = (binding: string) =>
      `import { settings } from "@typesugar/settings"; import * as n from "@typesugar/settings"; ${binding}; x.when("a");`;
    for (const binding of [
      "const x = settings",
      "const { settings: x } = n",
      "const x = { ...settings }",
      "declare const x: typeof settings",
    ]) {
      expect(settings(declarations, main(binding), "x.when").found).toBe(when);
    }
    for (const other of [
      "declare const x: { when(c: string): void }",
      "const x = Date.now() ? settings : { when(c: number) {} }",
      "const x = { ...settings, when(c: string) {} }",
    ]) {
      expect(settings(declarations, main(other), "x.when").found).toBeUndefined();
    }
  });

  it.each([
    [
      "a declare module",
      `declare module "@typesugar/settings" { export function shout(x: string): string }`,
    ],
    ["a destructured export", `export declare const { shout }: { shout(x: string): string };`],
  ])("%s, through a namespace import", (_what, declarations) => {
    const main = `import * as n from "@typesugar/settings"; n.shout("a");`;
    expect(settings(declarations, main, "n.shout").found).toBe(shout);
  });
});

describe("lookupMacroByName (non-import name sites: derive names, JSDoc tags)", () => {
  beforeEach(() => globalRegistry.clear());

  const derive = (module: string) =>
    defineDeriveMacro({ name: "Codec", module, description: module, expand: () => [] });

  it("a single provider is found by name, as before", () => {
    const d = derive("@acme/a");
    globalRegistry.register(d);
    const sf = ts.createSourceFile("/x.ts", `const x = 1;`, ts.ScriptTarget.Latest, true);
    expect(lookupMacroByName(sf, "Codec", "derive")).toBe(d);
  });

  it("several providers are disambiguated by the file's imports", () => {
    const a = derive("@acme/a");
    const b = derive("@acme/b");
    globalRegistry.register(a);
    globalRegistry.register(b);
    const sf = ts.createSourceFile(
      "/x.ts",
      `import { Codec } from "@acme/b";`,
      ts.ScriptTarget.Latest,
      true
    );
    expect(lookupMacroByName(sf, "Codec", "derive")).toBe(b);
  });
});

describe("resolveModuleSpecifier under pnpm's store layout", () => {
  it("uses the package's own node_modules segment, not `.pnpm`", () => {
    expect(
      resolveModuleSpecifier(
        "/proj/node_modules/.pnpm/@typesugar+validate@1.0.0/node_modules/@typesugar/validate/dist/index.d.ts"
      )
    ).toBe("@typesugar/validate");
  });
});
