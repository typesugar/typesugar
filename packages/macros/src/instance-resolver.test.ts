/**
 * Tests for Instance Resolver (PEP-038 Wave 2B).
 *
 * Verifies Scala 3-style instance resolution: local scope, explicit imports,
 * module-level search, registry fallback, and type-based matching.
 */

import { describe, it, expect, afterEach, beforeAll, beforeEach } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { InstanceScanner } from "./instance-scanner.js";
import { getDoInstanceModule } from "./do-instance-index.js";
import {
  resolveInstance,
  clearResolverCache,
  resolveDoNotationInstance,
  isAmbiguousDoNotationInstance,
  type ResolvedDoNotationInstance,
  brandMatchesForType,
  findInstanceInScopeByName,
  findNearInstances,
  type ResolutionResult,
} from "./instance-resolver.js";
import type { MacroContext } from "@typesugar/core";

/** resolveDoNotationInstance where one instance is in scope (never the ambiguity marker). */
function resolveUnambiguous(
  ...args: Parameters<typeof resolveDoNotationInstance>
): ResolvedDoNotationInstance | undefined {
  const r = resolveDoNotationInstance(...args);
  if (isAmbiguousDoNotationInstance(r)) throw new Error("unexpectedly ambiguous");
  return r;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const cleanups: (() => void)[] = [];

beforeEach(() => {
  clearResolverCache();
});

afterEach(() => {
  for (const fn of cleanups) fn();
  cleanups.length = 0;
  clearResolverCache();
});

interface ResolverTestContext {
  ctx: MacroContext;
  program: ts.Program;
  typeChecker: ts.TypeChecker;
  scanner: InstanceScanner;
  getType: (typeName: string) => ts.Type;
  cleanup: () => void;
}

/**
 * Create a multi-file ts.Program and a mock MacroContext for the entry file.
 * @param files - Map of relative file names to source code
 * @param entryFile - Which file to use as the "current" source file
 */
function createResolverContext(
  files: Record<string, string>,
  entryFile: string
): ResolverTestContext {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "resolver-test-"));
  const cleanup = () => fs.rmSync(tmpDir, { recursive: true, force: true });
  cleanups.push(cleanup);

  const filePaths: string[] = [];
  for (const [name, source] of Object.entries(files)) {
    const filePath = path.join(tmpDir, name);
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, source);
    filePaths.push(filePath);
  }

  const entryPath = path.join(tmpDir, entryFile);

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
  };

  const host = ts.createCompilerHost(options);
  const origGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fn, languageVersion, onError, shouldCreate) => {
    const sf = origGetSourceFile(fn, languageVersion, onError, shouldCreate);
    if (sf && filePaths.includes(fn)) {
      return ts.createSourceFile(fn, sf.text, languageVersion, true);
    }
    return sf;
  };

  const program = ts.createProgram(filePaths, options, host);
  const typeChecker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(entryPath)!;
  const scanner = new InstanceScanner();

  // Helper to get a ts.Type from a keyword name.
  // Uses TypeChecker internal methods to get intrinsic types — synthetic
  // keyword nodes created via ts.factory aren't bound to a source file and
  // resolve to `any`.
  const getType = (typeName: string): ts.Type => {
    const tc = typeChecker as any;
    const typeMap: Record<string, () => ts.Type> = {
      number: () => tc.getNumberType(),
      string: () => tc.getStringType(),
      boolean: () => tc.getBooleanType(),
      bigint: () => tc.getBigIntType(),
      undefined: () => tc.getUndefinedType(),
      null: () => tc.getNullType(),
    };
    const getter = typeMap[typeName];
    if (getter) return getter();
    throw new Error(`getType: unsupported type "${typeName}"`);
  };

  const ctx = {
    program,
    typeChecker,
    sourceFile,
    factory: ts.factory,
  } as unknown as MacroContext;

  return { ctx, program, typeChecker, scanner, getType, cleanup };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Instance Resolver", () => {
  it("finds @impl instance in local scope", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "main.ts": `
interface Ord<A> { compare(a: A, b: A): number }
/** @impl("Ord<number>") */
export const ordNumber = {
  compare: (a: number, b: number): number => a < b ? -1 : a > b ? 1 : 0,
};
      `,
      },
      "main.ts"
    );

    const result = resolveInstance(ctx, "Ord", getType("number"), scanner);

    expect(result).toBeDefined();
    expect(result!.kind).toBe("resolved");
    if (result!.kind === "resolved") {
      expect(result!.exportName).toBe("ordNumber");
      expect(result!.source).toBe("local-scope");
    }
  });

  it("finds instance via explicit import", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "lib.ts": `
interface Ord<A> { compare(a: A, b: A): number }
/** @impl("Ord<number>") */
export const ordNumber = {
  compare: (a: number, b: number): number => a < b ? -1 : a > b ? 1 : 0,
};
      `,
        "main.ts": `
import { ordNumber } from "./lib.js";
export const x = ordNumber;
      `,
      },
      "main.ts"
    );

    const result = resolveInstance(ctx, "Ord", getType("number"), scanner);

    expect(result).toBeDefined();
    expect(result!.kind).toBe("resolved");
    if (result!.kind === "resolved") {
      expect(result!.exportName).toBe("ordNumber");
      expect(result!.source).toBe("explicit-import");
    }
  });

  it("finds instance via module-level scan", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "lib.ts": `
interface Ord<A> { compare(a: A, b: A): number }
export const Ord: unique symbol = Symbol("Ord");
/** @impl("Ord<number>") */
export const ordNumber = {
  compare: (a: number, b: number): number => a < b ? -1 : a > b ? 1 : 0,
};
      `,
        "main.ts": `
import { Ord } from "./lib.js";
export const x = Ord;
      `,
      },
      "main.ts"
    );

    const result = resolveInstance(ctx, "Ord", getType("number"), scanner);

    expect(result).toBeDefined();
    expect(result!.kind).toBe("resolved");
    if (result!.kind === "resolved") {
      expect(result!.exportName).toBe("ordNumber");
      expect(result!.source).toBe("module-scan");
    }
  });

  // NOTE: the legacy "falls back to registry" test was removed — PEP-052 deleted
  // the process-global registry fallback; resolution is now purely scope-based.

  it("local scope beats explicit import", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "lib.ts": `
interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl("Eq<number>") */
export const eqNumber = { eq: (a: number, b: number): boolean => a === b };
      `,
        "main.ts": `
interface Eq<A> { equals(a: A, b: A): boolean }
import { eqNumber } from "./lib.js";

/** @impl("Eq<number>") */
export const localEqNumber = { eq: (a: number, b: number): boolean => a === b };
      `,
      },
      "main.ts"
    );

    const result = resolveInstance(ctx, "Eq", getType("number"), scanner);

    expect(result).toBeDefined();
    expect(result!.kind).toBe("resolved");
    if (result!.kind === "resolved") {
      expect(result!.exportName).toBe("localEqNumber");
      expect(result!.source).toBe("local-scope");
    }
  });

  it("explicit import beats module-level scan", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "lib-a.ts": `
interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl("Eq<number>") */
export const eqNumberA = { eq: (a: number, b: number): boolean => a === b };
      `,
        "lib-b.ts": `
interface Eq<A> { equals(a: A, b: A): boolean }
export const Eq: unique symbol = Symbol("Eq");
/** @impl("Eq<number>") */
export const eqNumberB = { eq: (a: number, b: number): boolean => a === b };
      `,
        "main.ts": `
import { eqNumberA } from "./lib-a.js";
import { Eq } from "./lib-b.js";
export const x = eqNumberA;
export const y = Eq;
      `,
      },
      "main.ts"
    );

    const result = resolveInstance(ctx, "Eq", getType("number"), scanner);

    expect(result).toBeDefined();
    expect(result!.kind).toBe("resolved");
    if (result!.kind === "resolved") {
      expect(result!.exportName).toBe("eqNumberA");
      expect(result!.source).toBe("explicit-import");
    }
  });

  it("detects ambiguity at same priority level", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "lib-a.ts": `
interface Ord<A> { compare(a: A, b: A): number }
export const Ord: unique symbol = Symbol("Ord");
/** @impl("Ord<number>") */
export const ordNumberA = { compare: (a: number, b: number): number => a - b };
      `,
        "lib-b.ts": `
interface Ord<A> { compare(a: A, b: A): number }
/** @impl("Ord<number>") */
export const ordNumberB = { compare: (a: number, b: number): number => a - b };
      `,
        "main.ts": `
import { Ord } from "./lib-a.js";
import { Ord as Ord2 } from "./lib-b.js";
export const x = Ord;
export const y = Ord2;
      `,
      },
      "main.ts"
    );

    const result = resolveInstance(ctx, "Ord", getType("number"), scanner);

    expect(result).toBeDefined();
    expect(result!.kind).toBe("ambiguous");
    if (result!.kind === "ambiguous") {
      expect(result!.candidates.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("returns undefined when no match", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "main.ts": `export const x = 1;`,
      },
      "main.ts"
    );

    const result = resolveInstance(ctx, "Ord", getType("number"), scanner);
    expect(result).toBeUndefined();
  });

  it("handles unresolvable import gracefully", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "main.ts": `
import { something } from "nonexistent-package";
export const x = 1;
      `,
      },
      "main.ts"
    );

    // Should not crash, just return undefined
    const result = resolveInstance(ctx, "Ord", getType("number"), scanner);
    expect(result).toBeUndefined();
  });

  it("type alias matches the underlying type", () => {
    const { ctx, scanner, typeChecker } = createResolverContext(
      {
        "main.ts": `
interface Ord<A> { compare(a: A, b: A): number }
type MyNum = number;

/** @impl("Ord<number>") */
export const ordNumber = {
  compare: (a: number, b: number): number => a < b ? -1 : a > b ? 1 : 0,
};

export const field: MyNum = 42;
      `,
      },
      "main.ts"
    );

    // Get the type of `field` which is `MyNum` (alias for `number`)
    const sourceFile = ctx.sourceFile;
    let fieldType: ts.Type | undefined;
    for (const stmt of sourceFile.statements) {
      if (ts.isVariableStatement(stmt)) {
        const decl = stmt.declarationList.declarations[0];
        if (ts.isIdentifier(decl.name) && decl.name.text === "field") {
          fieldType = typeChecker.getTypeAtLocation(decl);
          break;
        }
      }
    }
    expect(fieldType).toBeDefined();

    const result = resolveInstance(ctx, "Ord", fieldType!, scanner);

    expect(result).toBeDefined();
    expect(result!.kind).toBe("resolved");
    if (result!.kind === "resolved") {
      expect(result!.exportName).toBe("ordNumber");
    }
  });

  it("filters by typeclass name correctly", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "main.ts": `
interface Ord<A> { compare(a: A, b: A): number }
interface Show<A> { show(a: A): string }
/** @impl("Show<number>") */
export const showNumber = { show: (a: number): string => String(a) };

/** @impl("Ord<number>") */
export const ordNumber = {
  compare: (a: number, b: number): number => a < b ? -1 : a > b ? 1 : 0,
};
      `,
      },
      "main.ts"
    );

    const showResult = resolveInstance(ctx, "Show", getType("number"), scanner);
    expect(showResult).toBeDefined();
    expect(showResult!.kind).toBe("resolved");
    if (showResult!.kind === "resolved") {
      expect(showResult!.exportName).toBe("showNumber");
    }

    const ordResult = resolveInstance(ctx, "Ord", getType("number"), scanner);
    expect(ordResult).toBeDefined();
    expect(ordResult!.kind).toBe("resolved");
    if (ordResult!.kind === "resolved") {
      expect(ordResult!.exportName).toBe("ordNumber");
    }
  });

  it("clearResolverCache forces fresh resolution", () => {
    const { ctx, scanner, getType } = createResolverContext(
      {
        "main.ts": `
interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl("Eq<number>") */
export const eqNumber = { eq: (a: number, b: number): boolean => a === b };
      `,
      },
      "main.ts"
    );

    const r1 = resolveInstance(ctx, "Eq", getType("number"), scanner);
    expect(r1).toBeDefined();

    clearResolverCache();
    scanner.clearCache();

    const r2 = resolveInstance(ctx, "Eq", getType("number"), scanner);
    expect(r2).toBeDefined();
    expect(r2!.kind).toBe("resolved");
  });
});

describe("findInstanceInScopeByName (PEP-056 Wave 5)", () => {
  // The bug this wave exists to fix: findScannedInScope's local-file step only
  // called scanner.scanLocalFile (the pre-transform parse tree), unlike its
  // sibling resolveFromLocalScope, which also consults
  // scanner.getSynthesized(...) for instances registered during THIS transform
  // pass. A same-file `@derive(Numeric)` companion (e.g. `Point.Numeric`,
  // synthesized by expandDeriveDecorator mid-pass) was therefore invisible to
  // the companion-path walker in instance-extraction.ts's
  // resolveCompanionInstanceExpression, which calls findInstanceInScopeByName.
  const SOURCE = `class Point { constructor(public x: number, public y: number) {} }`;

  function registerSynthesizedPointNumeric(
    scanner: InstanceScanner,
    program: ts.Program,
    sourceFile: ts.SourceFile
  ): void {
    const classDecl = sourceFile.statements.find((s): s is ts.ClassDeclaration =>
      ts.isClassDeclaration(s)
    )!;
    const pointType = program.getTypeChecker().getTypeAtLocation(classDecl);
    scanner.registerSynthesized(program, sourceFile.fileName, {
      typeclassName: "Numeric",
      forType: pointType,
      forTypeString: "Point",
      exportName: "Point.Numeric",
      sourceModule: sourceFile.fileName,
      detectedVia: "derived",
    });
  }

  it("resolves a same-file @derive companion synthesized during the same pass", () => {
    const { ctx, program, scanner } = createResolverContext({ "main.ts": SOURCE }, "main.ts");
    registerSynthesizedPointNumeric(scanner, program, ctx.sourceFile);

    const hit = findInstanceInScopeByName(ctx, "Numeric", "Point", scanner);
    expect(hit).toBeDefined();
    expect(hit!.exportName).toBe("Point.Numeric");
    expect(hit!.modulePath).toBeUndefined();
  });

  it("does NOT resolve the companion when it isn't registered as synthesized (proves the positive case above actually depends on getSynthesized)", () => {
    const { ctx, scanner } = createResolverContext({ "main.ts": SOURCE }, "main.ts");
    // Deliberately NOT calling registerSynthesizedPointNumeric here.

    const hit = findInstanceInScopeByName(ctx, "Numeric", "Point", scanner);
    expect(hit).toBeUndefined();
  });
});

describe("an instance serves its own type, or one it reads all of", () => {
  /** 40 types with three references each, so that there are very many ways to go from one to another. */
  const schema = (name: string, last: string) =>
    Array.from({ length: 40 }, (_, i) => {
      const [a, b, c] = [1, 3, 5].map((by) => name + ((i * by + by) % 40));
      return `interface ${name}${i} { id: string; kind: "k${i}"; a: ${a}; b?: ${b}[]; c: ${c} | null; ${i === 39 ? last : ""} }`;
    }).join("\n");
  /** 24 types in a chain, by an optional field: a comparison that starts again at each takes minutes. */
  const chain = (name: string, last: string) =>
    Array.from({ length: 24 }, (_, i) => {
      const next = i < 23 ? `next?: ${name}${i + 1}` : last;
      return `interface ${name}${i} { id: string; ${next} }`;
    }).join("\n");
  const TYPES = `
${chain("Link", "n: number")}
${chain("LongerLink", "n: number; by?: 1")}
${schema("Row", "last: number")}
${schema("Again", "last: number")}
${schema("Colored", "last: Color")}
${schema("More", "last: number; by?: string")}
interface Eq<A> { equals(a: A, b: A): boolean }
interface Note { text: string }
interface Memo { text: string; by?: string }
interface Twin { by?: string; text: string }
interface Box<T> { v: T }
interface Doc { kind: "a"; m: Memo }
class Base { constructor(public n: number) {} area() { return 1; } }
class Same extends Base {}
class Tagged extends Base { tag?: string }
enum Color { Red, Green }
type Brand = string & { __brand?: "id" };
type Callback = () => void;
interface Address { street: string }
interface User { address: Address[] }
interface Tree { kids: Tree[] }
type Forest = { kids: Forest[] };
interface Shape { area(): number; self(): this }
interface Same2 extends Shape {}
class Fluent { s = "s"; self(): this { return this; } }
interface Fluent2 extends Fluent {}
interface Id<T> { id: string }
class Tag<T> { constructor(public name: string) {} }
interface Empty {}
type Deep<T, N extends 1[] = []> = N["length"] extends 240 ? T : { x: Deep<T, [...N, 1]> };
type Deep2<T, N extends 1[] = []> = N["length"] extends 240 ? T : { x: Deep2<T, [...N, 1]> };
type Growing<T> = Growing<T[]>[] | { n: T };
type Growing2<T> = Growing2<T[]>[] | { n: T; by?: 2 };
interface Form<T> { values: T; errors: Partial<Record<keyof T, string>> }
type Without<T> = { v: T; rest?: Omit<T, "text"> };
type If<T> = { v: T; d: T extends Color.Red ? Note : Memo };
type Opt<K extends number> = { [P in K]?: 1 };
interface Call { (): void; [key: string]: any }
type Change<T> = T | ((last: T) => T);
interface List<T> { v: T; next?: List<T>; get(): T; set?(v: T): void }
type Result<T> = { ok: true; v: T } | { ok: false };
interface NumberIn { at: NumberOut } interface NumberOut { in: NumberIn; v: number }
interface AnyIn { at: AnyOut } interface AnyOut { in: AnyIn; v: any }
interface NumberIn2 { at: NumberOut2 } interface NumberOut2 { in: NumberIn2; v: number }
interface ColorIn { at: ColorOut } interface ColorOut { in: ColorIn; v: Color }
interface AnyIn2 { at: AnyOut2 } interface AnyOut2 { in: AnyIn2; v: any }
type Handler<T> = { (value: T): void; (value: T, again: 1): void };
interface Endless<T> { v: number; next?: Endless<T[]> }
interface Endless2<T> { v: Color; next?: Endless2<T[]> }
type Many = ${Array.from({ length: 150 }, (_, i) => `{ kind: "k${i}" }`).join(" | ")};
type Many2 = ${Array.from({ length: 150 }, (_, i) => `{ kind: "k${149 - i}" }`).join(" | ")};
type Nested = Nested[] | { n: 1 };
type Nested2 = Nested2[] | { n: 1; by?: 2 };
declare const memo: Memo;
`;
  const of = (type: string) => `null! as ${type}`;

  const served: [what: string, own: string, value: string][] = [
    ["another name for its fields", "Note", of("{ text: string }")],
    ["fields in another order", "Twin", of("Memo")],
    ["readonly fields", "Memo", of("Readonly<Memo>")],
    ["one generic, arguments with the same fields", "Box<Twin[]>", of("Box<Memo[]>")],
    ["a tuple with labels", "[number, Note]", of("[n: number, note: Note]")],
    ["an object literal without an optional field", "Memo", `{ text: "a" }`],
    ["a frozen one", "Memo", `Object.freeze({ text: "a" as string })`],
    ["an empty literal", "Empty", `{}`],
    ["one inside a literal", "{ a: Empty; b?: 1 }", `{ a: {} }`],
    ["a literal inside a literal", "Doc", `{ kind: "a" as const, m: { text: "a" } }`],
    ["a literal with a computed key", "Record<string, Memo>", `{ [memo.text]: { text: "a" } }`],
    ["a literal with an `any` in it", "Memo", `{ text: JSON.parse("1") }`],
    ["a function that was written in place", "Callback", `() => {}`],
    ["a function type written out", "Callback", of("() => void")],
    ["a field's type written out", "User", of("{ address: { street: string }[] }")],
    ["a field's tuple with labels", "{ v: [number] }", of("{ v: [n: number] }")],
    ["a type inside itself", "Tree", of("Forest")],
    ["a schema written again", "Row0", of("Again0")],
    ["a schema with an enum far down", "Row0", of("Colored0")],
    ["a generic with a member of a union", "List<Note | Memo>", of("List<Memo>")],
    ["a built-in one", "Map<string, Note | Memo>", of("Map<string, Memo>")],
    ["an array", "(Note | Memo)[]", of("Memo[]")],
    ["one that is a union", "Result<Note | Memo>", of("Result<Memo>")],
    ["a union with a function in it", "Change<Note | Memo>", of("Change<Memo>")],
    ["a generic function", "Handler<Note | Memo>", of("Handler<Memo>")],
    ["a generic with an enum", "List<number>", of("List<Color>")],
    ["a field with an enum", "{ c: number }[]", of("{ c: Color }[]")],
    ["a field with a branded string", "{ id: string }", of("{ id: Brand }")],
    ["a field with a member of a union", "{ v: Note | Memo }", of("{ v: Memo }")],
    ["a function that gives one", "{ f(): Note | Memo }", of("{ f(): Memo }")],
    [
      "a function field written again",
      "{ f(a: Address, b?: 1): void }",
      of("{ f(x: { street: string }, y?: 1): void }"),
    ],
    ["a method that returns `this`", "Shape", of("Same2")],
    ["an interface that adds nothing to a class", "Fluent", of("Fluent2")],
    ["an argument that no field uses", "Id<unknown>", of("Id<User>")],
    ["one that no field of a class uses", "Tag<1>", of("Tag<2>")],
    ["any", "any", of("any")],
    ["a name that can't be found, for `any`", "{ v: any }", of("{ v: Missing }")],
    ["a member of a union", "Note | Memo", of("Memo")],
    ["a union of types with its fields", "Note", of("Note | Readonly<Note>")],
    ["fewer members of a union", "1 | Note | Memo", of("1 | Memo")],
    ["an enum", "number", of("Color")],
    ["a branded string", "string", of("Brand")],
    ["a branded number", "number", of("number & { __brand?: 1 }")],
  ];
  const refused: [own: string, value: string, why: string | undefined][] = [
    ["Note", of("Memo"), "for Note, which has no `by`"],
    ["Memo", of("Note"), "for Memo, which also has `by`"],
    ["Note", `({ ...memo })`, "for Note, which has no `by`"],
    ["Note[]", of("Memo[]"), "for Note[], which holds Note, which has no `by`"],
    ["[Note]", of("[m: Memo]"), "for [Note], which holds Note, which has no `by`"],
    ["Box<Note>", of("Box<Memo>"), "for Box<Note>, which holds Note, which has no `by`"],
    ["Note | 1", of("Memo | 1"), "which has the member Note, which has no `by`"],
    ["{ at: Note }", of("{ at: Memo }"), "which declares `at` as Note, not Memo"],
    ["{ at: Note }", `{ at: memo }`, "which declares `at` as Note, not Memo"],
    ["Base", of("Tagged"), "for Base, which has no `tag`"],
    ["Base", of("Same"), "and a class needs an instance of its own"],
    ["(a: 1) => void", of("(a: 1, b?: 1) => void"), "which is another type"],
    ["{ f: (a?: 1) => void }", of("{ f: (a: 1 | undefined) => void }"), "declares `f` as"],
    ["{ f(...a: 1[]): void }", of("{ f(a: 1[]): void }"), undefined],
    ["{ f(): Note }", of("{ f(): Memo }"), "declares `f` as"],
    ["{ f(a: Note): void }", of("{ f(a: Memo): void }"), "declares `f` as"],
    ["{ f<T>(a: T): T }", of("{ f<U>(a: U): U }"), "declares `f` as"],
    ["{ f<T>(a: 1): void }", of("{ f(a: 1): void }"), "declares `f` as"],
    ["{ f(a: 1): 1; f(a: 2): 2 }", of("{ f(a: 1): 1; f(a: 2): 2 }"), "declares `f` as"],
    ["{ f(...a: any[]): void }", of("{ f(a: any[]): void }"), "declares `f` as"],
    ["{ f: Callback & { n?: 1 } }", of("{ f: Callback }"), "declares `f` as"],
    ["{ p: Base }", of("{ p: Same }"), "declares `p` as Base, not Same"],
    ["{ v: any }", of("{ v: number }"), "declares `v` as any, not number"],
    ["{ v: number }", of("{ v: any }"), "declares `v` as number, not any"],
    ["Empty", of("{}"), "which is another type"],
    ["Map<string, Note>", of("Map<string, Memo>"), "which holds Note, which has no `by`"],
    ["Form<Note | Memo>", of("Form<Memo>"), "which declares `errors` as"],
    ["Form<Note | Memo>[]", of("Form<Memo>[]"), "which holds Form<Memo | Note>, which declares"],
    ["Without<Note | Memo>", of("Without<Memo>"), "declares `rest` as"],
    ["If<number>", of("If<Color>"), "declares `d` as Note, not"],
    ["Opt<Color>", of("Opt<number>"), "which holds Color, which doesn't have every number"],
    ["{ f(): void }", of("{ f: Call }"), "declares `f` as"],
    ["{ f: { (): 1; new (): Note } }", of("{ f: { (): 1; new (): Memo } }"), "declares `f` as"],
    ["Row0", of("More0"), "for Row0, which declares"],
    ["Link0", of("LongerLink0"), "for Link0, which declares `next` as"],
    ["Color", of("number"), "for Color, which doesn't have every number"],
    ["Color | string", of("number | string"), "which doesn't have every number"],
    ["{ c: Color }", of("{ c: number }"), "declares `c` as Color, not number"],
    // The first member of one union isn't the first of the other. While they are compared, `NumberIn` is
    // taken for `AnyIn2`, which has the `any` in it.
    [
      "{ u: NumberOut | AnyOut; v: NumberIn }",
      of("{ u: AnyOut2 | NumberOut2; v: AnyIn2 }"),
      "declares `v` as NumberIn, not AnyIn2",
    ],
    [
      "{ u: NumberOut | AnyOut; v: NumberIn }",
      of("{ u: AnyOut2 | ColorOut; v: AnyIn2 }"),
      "declares `v` as NumberIn, not AnyIn2",
    ],
    ["Deep<string>", of("Deep2<string>"), "which is too big to compare"],
    ["{ a: Deep<1>; n?: 1 }", `{ a: null! as Deep2<1> }`, "which is too big to compare"],
    ["Growing<1>", of("Growing2<1>"), "which is too big to compare"],
    ["Endless<1>", of("Endless2<1>"), "which is too big to compare"],
    ["Many", of("Many2"), "which is too big to compare"],
    [`Omit<Date, "getDay"> & { getDay(): any }`, of("Date"), "which is another type"],
    ["Nested", of("Nested2"), "for Nested, which has"],
    ["{ at: Note; n?: 1 }", `{ at: memo }`, "which declares `at` as Note, not Memo"],
    ["number[]", of("any[]"), "which holds number, which is another type"],
    ["any[]", of("number[]"), "which holds any, which is another type"],
    ["{ other: number }", of("Memo"), undefined], // unrelated, so not named
  ];

  /** One program, with a file for each case. */
  let base: ResolverTestContext;
  const fileOf = (own: string, value: string) =>
    `case${[...served.map(([, o, v]) => o + v), ...refused.map(([o, v]) => o + v)].indexOf(own + value)}.ts`;
  beforeAll(() => {
    const files: Record<string, string> = {};
    for (const [own, value] of [...served.map(([, o, v]) => [o, v]), ...refused]) {
      files[fileOf(own!, value!)] = `${TYPES}
/** @impl Eq<${own}> */
export const eqOwn: Eq<${own}> = { equals: () => true };
export const probe = ${value};
`;
    }
    base = createResolverContext(files, "case0.ts");
  });

  /** Resolve `Eq` for the type of `value` with one instance, for `own`, in scope. */
  function serve(own: string, value: string) {
    const sourceFile = base.program
      .getSourceFiles()
      .find((f) => path.basename(f.fileName) === fileOf(own, value))!;
    const ctx = { ...base.ctx, sourceFile } as MacroContext;
    const probe = sourceFile.statements.at(-1) as ts.VariableStatement;
    const type = ctx.typeChecker.getTypeAtLocation(probe.declarationList.declarations[0].name);
    const found = resolveInstance(ctx, "Eq", type, base.scanner)?.kind === "resolved";
    return { found, near: findNearInstances(ctx, "Eq", type) };
  }

  it.each(served)("%s is served", (_, own, value) => {
    expect(serve(own, value)).toEqual({ found: true, near: [] });
  });

  it.each(refused)("Eq<%s> isn't used for %s", (own, value, why) => {
    const { found, near } = serve(own, value);
    expect(found).toBe(false);
    expect(near).toEqual(why === undefined ? [] : [expect.stringMatching(/^`eqOwn` is for /)]);
    if (why !== undefined) expect(near[0]).toContain(why);
  });
});

describe("resolveDoNotationInstance (PEP-052 Wave 3)", () => {
  it("finds a local @impl FlatMap instance by brand", () => {
    const t = createResolverContext(
      {
        "main.ts": `
import type { FlatMap } from "@typesugar/std";
/** @impl FlatMap<Box> */
const flatMapBox = { flatMap: (fa: any, f: any) => f(fa) };
export {};
        `,
      },
      "main.ts"
    );

    const hit = resolveUnambiguous(t.ctx, "FlatMap", "Box", t.scanner);
    expect(hit).toBeDefined();
    expect(hit!.exportName).toBe("flatMapBox");
    expect(hit!.modulePath).toBeUndefined();
  });

  it("finds an imported instance via side-effect import (module scan)", () => {
    const t = createResolverContext(
      {
        "instances.ts": `
import type { FlatMap } from "@typesugar/std";
/**
 * @impl FlatMap<Task>
 * @do-methods bind=andThen map=map style=static receiver=Task
 */
export const flatMapTask = {};
        `,
        "main.ts": `
import "./instances.js";
export {};
        `,
      },
      "main.ts"
    );

    const hit = resolveUnambiguous(t.ctx, "FlatMap", "Task", t.scanner);
    expect(hit).toBeDefined();
    expect(hit!.exportName).toBe("flatMapTask");
    expect(hit!.modulePath).toContain("instances");
    expect(hit!.doMeta).toEqual({
      bind: "andThen",
      map: "map",
      style: "static",
      receiver: "Task",
    });
  });

  it("matches the HKT-tag spelling: @impl FlatMap<OptionF> serves brand Option", () => {
    const t = createResolverContext(
      {
        "main.ts": `
import type { FlatMap } from "@typesugar/std";
/** @impl FlatMap<OptionF> */
const flatMapOption = {};
export {};
        `,
      },
      "main.ts"
    );

    const hit = resolveUnambiguous(t.ctx, "FlatMap", "Option", t.scanner);
    expect(hit?.exportName).toBe("flatMapOption");
  });

  it("does not find instances from modules the file never imports", () => {
    const t = createResolverContext(
      {
        "instances.ts": `
import type { FlatMap } from "@typesugar/std";
/** @impl FlatMap<Task> */
export const flatMapTask = {};
        `,
        "main.ts": `export {};`,
      },
      "main.ts"
    );

    expect(resolveUnambiguous(t.ctx, "FlatMap", "Task", t.scanner)).toBeUndefined();
  });

  it("filters by typeclass: a ParCombine instance does not satisfy FlatMap", () => {
    const t = createResolverContext(
      {
        "main.ts": `
import type { ParCombine } from "@typesugar/std";
/** @impl ParCombine<Task> */
const parCombineTask = {};
export {};
        `,
      },
      "main.ts"
    );

    expect(resolveUnambiguous(t.ctx, "FlatMap", "Task", t.scanner)).toBeUndefined();
    expect(resolveUnambiguous(t.ctx, "ParCombine", "Task", t.scanner)).toBeDefined();
  });
});

describe("brandMatchesForType", () => {
  it("matches exact and F-suffixed spellings only", () => {
    expect(brandMatchesForType("Option", "Option")).toBe(true);
    expect(brandMatchesForType("OptionF", "Option")).toBe(true);
    expect(brandMatchesForType("Option", "OptionF")).toBe(false);
    expect(brandMatchesForType("OptionFF", "Option")).toBe(false);
    expect(brandMatchesForType("Array", "Option")).toBe(false);
  });
});

describe("getDoInstanceModule (PEP-052 Wave 4)", () => {
  it("finds a provider-declared @do-instance-module tag anywhere in the program", () => {
    const t = createResolverContext(
      {
        // NOT imported by main.ts — reachable in the program via other.ts,
        // mirroring a provider package whose .d.ts is in the program while
        // the current file lacks the activation import.
        "provider.ts": `
import type { FlatMap } from "@typesugar/std";
/**
 * @impl FlatMap<TaskF>
 * @do-instance-module my-lib/syntax/do
 */
export const flatMapTask = {};
        `,
        "other.ts": `import "./provider.js"; export {};`,
        "main.ts": `import "./other.js"; export {};`,
      },
      "main.ts"
    );

    // Exact declared name and the brand convention (TaskF serves Task).
    expect(getDoInstanceModule(t.program, "TaskF")).toBe("my-lib/syntax/do");
    expect(getDoInstanceModule(t.program, "Task")).toBe("my-lib/syntax/do");
    expect(getDoInstanceModule(t.program, "Unknown")).toBeUndefined();
  });

  it("reads the type from the annotation beside a bare @impl", () => {
    const provider = `
import type { FlatMap } from "@typesugar/std";
interface TaskF { readonly _tag: "Task" }
/**
 * @impl
 * @do-instance-module my-lib/syntax/do
 */
export const flatMapTask: FlatMap<TaskF> = {} as never;
`;
    const files = { "provider.ts": provider, "main.ts": `import "./provider.js"; export {};` };
    const t = createResolverContext(files, "main.ts");
    expect(getDoInstanceModule(t.program, "TaskF")).toBe("my-lib/syntax/do");
    expect(getDoInstanceModule(t.program, "Task")).toBe("my-lib/syntax/do");
  });

  it("not of an instance without a tag, which an import doesn't bring", () => {
    const provider = `
import type { FlatMap } from "@typesugar/std";
interface TaskF { readonly _tag: "Task" }
/** @do-instance-module my-lib/syntax/do */
export const flatMapTask: FlatMap<TaskF> = {} as never;
`;
    const files = { "provider.ts": provider, "main.ts": `import "./provider.js"; export {};` };
    const t = createResolverContext(files, "main.ts");
    expect(getDoInstanceModule(t.program, "Task")).toBeUndefined();
  });
});
