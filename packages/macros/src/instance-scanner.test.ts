/**
 * Tests for InstanceScanner (PEP-038 Wave 2A).
 *
 * Verifies that the scanner discovers typeclass instances from module exports
 * via @impl JSDoc tags and type annotations.
 */

import { describe, it, expect, afterEach } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import {
  InstanceScanner,
  parseDoMethodsTag,
  DEFAULT_DO_METHODS,
  derivedTypeclassesOf,
  type ScannedInstance,
} from "./instance-scanner.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface TestModule {
  program: ts.Program;
  typeChecker: ts.TypeChecker;
  moduleSymbol: ts.Symbol;
  resolvedPath: string;
  cleanup: () => void;
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups) fn();
  cleanups.length = 0;
});

/**
 * Create a real ts.Program from source so we get a working TypeChecker.
 * Overrides getSourceFile to re-parse with setParentNodes=true so JSDoc
 * tags are visible (TypeScript 5.3+ optimization workaround).
 */
function createTestModule(source: string, fileName = "test-module.ts"): TestModule {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scanner-test-"));
  const filePath = path.join(tmpDir, fileName);
  fs.writeFileSync(filePath, source);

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
    if (sf && fn === filePath) {
      // Re-parse with setParentNodes=true for JSDoc tag visibility
      return ts.createSourceFile(fn, sf.text, languageVersion, true);
    }
    return sf;
  };

  const program = ts.createProgram([filePath], options, host);
  const typeChecker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(filePath)!;
  const moduleSymbol = typeChecker.getSymbolAtLocation(sourceFile)!;

  const cleanup = () => fs.rmSync(tmpDir, { recursive: true, force: true });
  cleanups.push(cleanup);

  return { program, typeChecker, moduleSymbol, resolvedPath: filePath, cleanup };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("InstanceScanner", () => {
  it("detects @impl JSDoc tag", () => {
    const mod = createTestModule(`
interface Ord<A> { compare(a: A, b: A): number; }
/** @impl("Ord<number>") */
export const ordNumber = {
  compare: (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0),
};
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      typeclassName: "Ord",
      forTypeString: "number",
      exportName: "ordNumber",
      detectedVia: "impl-tag",
    });
  });

  it("detects type annotation fallback", () => {
    const mod = createTestModule(`
interface Ord<A> { compare(a: A, b: A): number; }
export const ordNumber: Ord<number> = {
  compare: (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0),
};
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      typeclassName: "Ord",
      forTypeString: "number",
      exportName: "ordNumber",
      detectedVia: "type-annotation",
    });
  });

  it("@impl tag takes precedence over type annotation", () => {
    const mod = createTestModule(`
interface Show<A> { show(a: A): string; }
/** @impl("Show<number>") */
export const showNumber: Show<number> = {
  show: (a: number): string => String(a),
};
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(1);
    expect(results[0].detectedVia).toBe("impl-tag");
  });

  it("ignores plain exports without annotations", () => {
    const mod = createTestModule(`
export const PI = 3.14159;
export const greeting = "hello";
export function add(a: number, b: number) { return a + b; }
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(0);
  });

  it("ignores function exports (generic factories)", () => {
    const mod = createTestModule(`
export function showArray<A>(elementShow: { show: (a: A) => string }) {
  return {
    show: (arr: A[]): string => arr.map(x => elementShow.show(x)).join(", "),
  };
}
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(0);
  });

  it("caches results and clearCache forces re-scan", () => {
    const mod = createTestModule(`
interface Eq<A> { eq(a: A, b: A): boolean }
/** @impl */
export const eqNumber: Eq<number> = { eq: (a, b) => a === b };
    `);

    const scanner = new InstanceScanner();
    const scan = () => scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);
    const [first] = scan();
    expect(first.exportName).toBe("eqNumber");
    // The same object: read once
    expect(scan()[0]).toBe(first);

    scanner.clearCache();
    const [again] = scan();
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });

  it("reads only the instances of the typeclass that is asked for, by its declaration", () => {
    const mod = createTestModule(`
import type { Eq as Other } from "./other";
interface Eq<A> { eq(a: A, b: A): boolean }
interface Ord<A> { compare(a: A, b: A): number }
type EqOf<A> = Eq<A[]>;
type Same<T> = T;
/** @impl */ export const eqNumber: Eq<number> = null!;
/** @impl Eq<string> */ export const eqString = { eq: (a: string, b: string) => a === b };
/** @impl */ export function eqArray<A>(E: Eq<A>): EqOf<A> { return null!; }
/** @impl */ export function eqSet<A>(E: Eq<A>): Same<Eq<Set<A>>> { return null!; }
/** @impl */ export const other: Other<number> = null!;
/** @impl */ export const ordNumber: Ord<number> = null!;
/** @impl Ord<string> */ export const ordString = { compare: () => 0 };
/** @impl */ export function ordArray<A>(O: Ord<A>): Ord<A[]> { return null!; }
export const untagged: Ord<boolean> = null!;
    `);
    const { typeChecker: checker, moduleSymbol, resolvedPath, program } = mod;
    const eq = checker.resolveName(
      "Eq",
      program.getSourceFile(resolvedPath),
      ts.SymbolFlags.Type,
      false
    )!;

    const asked: string[] = [];
    const counting: ts.TypeChecker = {
      ...checker,
      getTypeFromTypeNode: (node) => {
        asked.push(node.getText());
        return checker.getTypeFromTypeNode(node);
      },
      getTypeAtLocation: (node) => {
        asked.push(node.getText());
        return checker.getTypeAtLocation(node);
      },
    };
    const scanner = new InstanceScanner();
    const scan = (wanted?: { name: string; symbol: ts.Symbol }) =>
      scanner
        .scanModule(counting, moduleSymbol, resolvedPath, program, undefined, wanted)
        .map((i) => i.exportName)
        .sort();

    expect(scan({ name: "Eq", symbol: eq })).toEqual(["eqArray", "eqNumber", "eqSet", "eqString"]);
    expect(asked.filter((text) => /Ord|Other/.test(text))).toEqual([]);
    expect(scan()).toContain("ordArray");
  });

  /** What a lookup finds in the module `source` for the typeclass that `name` means `at` a namespace. */
  function finder(source: string) {
    const { program, typeChecker, moduleSymbol, resolvedPath } = createTestModule(source);
    const scanner = new InstanceScanner();
    const failures: string[] = [];
    const file = program.getSourceFile(resolvedPath)!;
    const find = (name?: string, at: ts.Node = file): string[] => {
      const symbol = name && typeChecker.resolveName(name, at, ts.SymbolFlags.Type, false);
      const wanted = name && symbol ? { name, symbol } : undefined;
      if (name && !wanted) throw new Error(`no ${name}`);
      const warn = (_: ts.Node, error: unknown): number => failures.push(String(error));
      const module = [typeChecker, moduleSymbol, resolvedPath, program, warn, wanted] as const;
      return [...scanner.scanModule(...module), ...scanner.scanNamespaceReexports(...module)].map(
        (i) => `${i.exportName}: ${i.typeclassName}<${i.forTypeString}>`
      );
    };
    return { find, failures, file };
  }

  const TWO = `import { derived } from "typesugar";
interface Eq<A> { eq(a: A, b: A): boolean }
interface Ord<A> { compare(a: A, b: A): number }
`;

  it.each([
    [
      "a function's long tag that names another typeclass than it returns",
      `/** @impl Eq<Set<A>> */ export function made<A>(O: Ord<A>): Ord<Set<A>> { return null!; }`,
      { Eq: [], Ord: ["made: Ord<Set<A>>"] },
    ],
    [
      "an alias of one of its arguments, as what a function returns",
      `type Second<A, B> = B;
/** @impl */ export function made<A>(O: Ord<A>): Second<Eq<A>, Ord<Set<A>>> { return null!; }`,
      { Eq: [], Ord: ["made: Ord<Set<A>>"] },
    ],
    [
      "an alias without arguments beside a derived<...>() of another typeclass",
      `type EqOfNumber = Eq<number>;
/** @impl */ export const own: EqOfNumber = derived<Ord<string>>();`,
      { Eq: ["own: Eq<number>"], Ord: [] },
    ],
    [
      "a type that is no typeclass beside a derived<...>()",
      `interface Both extends Eq<string>, Ord<string> {}
/** @impl */ export const own: Both = derived<Ord<string>>();`,
      { Eq: [], Ord: ["own: Ord<string>"] },
    ],
  ])("finds one whose typeclass its text doesn't say for sure: %s", (_, text, expected) => {
    for (const order of [
      ["Eq", "Ord"],
      ["Ord", "Eq"],
    ] as const) {
      const { find } = finder(TWO + text);
      const found = Object.fromEntries(order.map((name) => [name, find(name)]));
      expect(found).toEqual(expected);
      expect(find()).toEqual([...expected.Eq, ...expected.Ord]);
    }
  });

  it("a name that means one typeclass in the file and another in a namespace", () => {
    const { find, file } = finder(`${TWO}
/** @impl */ export const outer: Eq<number> = null!;
/** @impl Eq<string> */ export const tagged = { eq: () => true };
export namespace In {
  export interface Eq<A> { same(a: A): A }
  /** @impl */ export const inner: Eq<number> = null!;
  /** @impl Eq<string> */ export const tagged = { same: (a: string) => a };
}
/** @impl */ export const last: Eq<boolean> = null!;
`);
    const inside = file.statements.find(ts.isModuleDeclaration)!.body!;
    const outside = ["last: Eq<boolean>", "outer: Eq<number>", "tagged: Eq<string>"];
    expect(find("Eq").sort()).toEqual(outside);
    expect(find("Eq", inside).sort()).toEqual(["In.inner: Eq<number>", "In.tagged: Eq<string>"]);
  });

  it("a tag that names no typeclass is reported once, whichever typeclass is asked for", () => {
    const { find, failures } = finder(`${TWO}
/** @impl Gone<string> */ export const lost = { eq: () => true };
/** @impl */ export const eqNumber: Eq<number> = null!;
`);
    expect(find("Ord")).toEqual([]);
    expect(failures).toEqual([expect.stringContaining("Gone")]);
    expect([find("Eq"), find("Ord"), find()].map((all) => all.length)).toEqual([1, 0, 1]);
    expect(failures).toHaveLength(1);
  });

  it("finds multiple annotated exports", () => {
    const mod = createTestModule(`
interface Show<A> { show(a: A): string; }
interface Eq<A> { eq(a: A, b: A): boolean; }
interface Ord<A> { compare(a: A, b: A): number; }
/** @impl("Show<number>") */
export const showNumber = { show: (a: number): string => String(a) };

/** @impl("Eq<number>") */
export const eqNumber = { eq: (a: number, b: number): boolean => a === b };

/** @impl("Ord<string>") */
export const ordString = { compare: (a: string, b: string): number => a.localeCompare(b) };
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(3);
    const names = results.map((r) => r.exportName).sort();
    expect(names).toEqual(["eqNumber", "ordString", "showNumber"]);
  });

  it("handles nested generics in @impl tag", () => {
    const mod = createTestModule(`
interface Numeric<A> { add(a: A, b: A): A; }
/** @impl("Numeric<Expression<number>>") */
export const numericExprNumber = { add: (a: any, b: any) => a };
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      typeclassName: "Numeric",
      forTypeString: "Expression<number>",
    });
  });

  it("returns empty array for module with no exports", () => {
    const mod = createTestModule(`
const internal = 42;
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(0);
  });

  it("follows re-exports to their original declarations", () => {
    // Create two files: provider.ts exports instances, consumer.ts re-exports them
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scanner-reexport-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const providerPath = path.join(tmpDir, "provider.ts");
    fs.writeFileSync(
      providerPath,
      `
export interface Ord<A> { compare(a: A, b: A): number; }
/** @impl("Ord<number>") */
export const ordNumber = { compare: (a: number, b: number): number => a < b ? -1 : a > b ? 1 : 0 };
    `
    );

    const consumerPath = path.join(tmpDir, "consumer.ts");
    fs.writeFileSync(
      consumerPath,
      `
export { ordNumber } from "./provider.js";
    `
    );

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
      if (sf && (fn === providerPath || fn === consumerPath)) {
        return ts.createSourceFile(fn, sf.text, languageVersion, true);
      }
      return sf;
    };

    const program = ts.createProgram([consumerPath, providerPath], options, host);
    const typeChecker = program.getTypeChecker();
    const consumerSF = program.getSourceFile(consumerPath)!;
    const consumerSymbol = typeChecker.getSymbolAtLocation(consumerSF)!;

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(typeChecker, consumerSymbol, consumerPath);

    // Re-exported symbols should be discovered by following to the original declaration
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      typeclassName: "Ord",
      forTypeString: "number",
      exportName: "ordNumber",
    });
  });

  it("finds no instances in primitives.ts (its dictionaries name no typeclass in scope)", () => {
    // Integration test: scan the actual primitives.ts source file
    const primitivesPath = path.resolve(__dirname, "primitives.ts");
    const source = fs.readFileSync(primitivesPath, "utf-8");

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
      if (fn === primitivesPath) {
        return ts.createSourceFile(fn, source, languageVersion, true);
      }
      return origGetSourceFile(fn, languageVersion, onError, shouldCreate);
    };

    // primitives.ts imports from ./typeclass.js — stub it to avoid resolution errors
    const stubPath = path.resolve(__dirname, "typeclass.ts");
    host.fileExists = (fn) => fn === primitivesPath || fn === stubPath || ts.sys.fileExists(fn);

    const program = ts.createProgram([primitivesPath], options, host);
    const typeChecker = program.getTypeChecker();
    const sourceFile = program.getSourceFile(primitivesPath)!;
    const moduleSymbol = typeChecker.getSymbolAtLocation(sourceFile)!;

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(typeChecker, moduleSymbol, primitivesPath);

    // The dictionaries carry no @impl tags: the typeclasses they would name
    // are declared in @typesugar/std, not here (PEP-060 item 13, wave 3).
    expect(results).toEqual([]);
  });
});

describe("@do-methods metadata (PEP-052 Wave 3)", () => {
  it("parses key=value pairs and attaches doMeta to the scanned instance", () => {
    const mod = createTestModule(`
interface FlatMap<F> { flatMap(fa: unknown, f: unknown): unknown; }
/**
 * @impl FlatMap<Promise>
 * @do-methods bind=then map=then orElse=catch
 */
export const flatMapPromise = { flatMap: (fa: any, f: any) => fa.then(f) };
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(1);
    expect(results[0].doMeta).toEqual({
      bind: "then",
      map: "then",
      orElse: "catch",
      style: "method",
    });
  });

  it("parses style=static receiver=... for static-call emission", () => {
    const mod = createTestModule(`
interface FlatMap<F> { flatMap(fa: unknown, f: unknown): unknown; }
/**
 * @impl FlatMap<Effect>
 * @do-methods bind=flatMap map=map orElse=catchAll style=static receiver=Effect
 */
export const flatMapEffect = {};
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results[0].doMeta).toEqual({
      bind: "flatMap",
      map: "map",
      orElse: "catchAll",
      style: "static",
      receiver: "Effect",
    });
  });

  it("leaves doMeta undefined when the tag is absent (defaults applied by consumers)", () => {
    const mod = createTestModule(`
interface FlatMap<F> { flatMap(fa: unknown, f: unknown): unknown; }
/** @impl FlatMap<Array> */
export const flatMapArray = {};
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results[0].doMeta).toBeUndefined();
    expect(DEFAULT_DO_METHODS).toEqual({ bind: "flatMap", map: "map", style: "method" });
  });

  it("captures unknown keys and malformed pairs as unrecognized (warned at use sites)", () => {
    const sf = ts.createSourceFile(
      "x.ts",
      `/**
 * @do-methods bind=chain frobnicate=yes =bad noequals map=select style=statik
 */
const inst = {};`,
      ts.ScriptTarget.Latest,
      true
    );
    const meta = parseDoMethodsTag(sf.statements[0]);
    expect(meta).toEqual({
      bind: "chain",
      map: "select",
      style: "method",
      unrecognized: ["frobnicate=yes", "=bad", "noequals", "style=statik"],
    });
  });
});

describe("resolveTypeString keyword resolution (PEP-052 Wave 5 review fix)", () => {
  // On some ts.TypeChecker instances, resolving a keyword type via an
  // unbound synthetic node (ts.factory.createKeywordTypeNode +
  // getTypeFromTypeNode) silently returns `any` instead of the keyword's own
  // type — and `any` is bidirectionally assignable to/from everything, so
  // two DIFFERENT type-annotated instances (e.g. `Show<symbol>` and
  // `Show<number>`) would incorrectly resolve to the "same" forType and be
  // reported as an ambiguous instance pair. Exercised end-to-end (not just
  // resolveTypeString in isolation) because the bug is specifically about
  // cross-instance type MATCHING, not single-type resolution.
  it("does not conflate `symbol`, `unknown`, `object`, and `number` typed instances with each other", () => {
    const mod = createTestModule(`
interface Ord<A> { compare(a: A, b: A): number; }
/** @impl Ord<symbol> */
export const ordSymbol = { compare: (a: symbol, b: symbol) => 0 };
/** @impl Ord<unknown> */
export const ordUnknown = { compare: (a: unknown, b: unknown) => 0 };
/** @impl Ord<object> */
export const ordObject = { compare: (a: object, b: object) => 0 };
/** @impl Ord<number> */
export const ordNumber = { compare: (a: number, b: number) => 0 };
    `);

    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);

    expect(results).toHaveLength(4);
    const bySymbolName = new Map(results.map((r) => [r.exportName, r]));
    // Every instance must resolve to a DEFINED forType — not just "not Any".
    // A keyword silently regressing to `undefined` (e.g. an internal
    // TypeChecker getter disappearing in a future TS version, falling into
    // the any-guard's undefined return) would pass a weaker "falsy-Any"
    // check while the instance quietly becomes unresolvable in production.
    for (const r of results) {
      expect(r.forType, `${r.exportName} must resolve to a concrete type`).toBeDefined();
      expect(r.forType!.flags & ts.TypeFlags.Any).toBe(0);
    }
    // And each instance's resolved forType must be distinct — none should
    // have silently collapsed to `any` or to each other.
    const forTypes = new Set(results.map((r) => bySymbolName.get(r.exportName)!.forType));
    expect(forTypes.size).toBe(4);
  });
});

describe("@derive companions of an exported type (a library's instances)", () => {
  it("in a .d.ts: each companion member the @derive tag names, typed by the type itself", () => {
    const mod = createTestModule(
      `/** @derive(Eq, Ord) */
export interface Point { x: number; y: number }
export declare namespace Point {
  const Eq: { equals: (a: Point, b: Point) => boolean };
}
`,
      "lib.d.ts"
    );
    const results = new InstanceScanner().scanModule(
      mod.typeChecker,
      mod.moduleSymbol,
      mod.resolvedPath
    );
    // Ord is named but has no member (its derive failed): not an instance.
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      typeclassName: "Eq",
      exportName: "Point.Eq",
      forTypeString: "Point",
      detectedVia: "derived",
    });
    const sf = mod.program.getSourceFile(mod.resolvedPath)!;
    const pointSym = mod.typeChecker.getSymbolAtLocation(
      (sf.statements[0] as ts.InterfaceDeclaration).name
    )!;
    expect(results[0].forType).toBe(mod.typeChecker.getDeclaredTypeOfSymbol(pointSym));
  });

  it("in a .d.ts: a namespace member's own @impl tag (the decorator form leaves no @derive)", () => {
    const mod = createTestModule(
      `export interface Eq<A> { equals(a: A, b: A): boolean }
export declare class Money { amount: number }
export declare namespace Money {
  /** @impl Eq<Money> */
  const Eq: { equals: (a: Money, b: Money) => boolean };
  const notAnInstance: number;
}
`,
      "money.d.ts"
    );
    const results = new InstanceScanner().scanModule(
      mod.typeChecker,
      mod.moduleSymbol,
      mod.resolvedPath
    );
    expect(results).toEqual([
      expect.objectContaining({
        typeclassName: "Eq",
        exportName: "Money.Eq",
        forTypeString: "Money",
      }),
    ]);
    expect(results[0].forType).toBeDefined();
  });

  it("the type of a tag beside it in the namespace, exported or not, and not the file's", () => {
    const mod = createTestModule(
      `export interface Eq<A> { equals(a: A, b: A): boolean }
export interface Pt { q: string }
export namespace geo {
  export interface Pt { x: number }
  interface Own { y: number }
  /** @impl Eq<Pt> */
  export const eqPt = { equals: (a: Pt, b: Pt) => a.x === b.x };
  /** @impl Eq<Own> */
  export const eqOwn = { equals: (a: Own, b: Own) => a.y === b.y };
}
`
    );
    const results = new InstanceScanner().scanModule(
      mod.typeChecker,
      mod.moduleSymbol,
      mod.resolvedPath
    );
    const members = results.map((r) => [
      r.exportName,
      r.forType?.getProperties().map((p) => p.name),
    ]);
    expect(members).toEqual([
      ["geo.eqPt", ["x"]],
      ["geo.eqOwn", ["y"]],
    ]);
  });

  it("a .d.ts with both the @derive tag and the member's @impl tag: one instance", () => {
    const mod = createTestModule(
      `/** @derive(Eq) */
export interface Point { x: number }
export declare namespace Point {
  /** @impl Eq<Point> */
  const Eq: { equals: (a: Point, b: Point) => boolean };
}
`,
      "both.d.ts"
    );
    const results = new InstanceScanner().scanModule(
      mod.typeChecker,
      mod.moduleSymbol,
      mod.resolvedPath
    );
    expect(results.map((r) => r.exportName)).toEqual(["Point.Eq"]);
  });

  it("in a .d.ts: reads a type's declaration only where its file has a derive tag", () => {
    const scan = (doc: string) => {
      const mod = createTestModule(
        `/** ${doc} */
export interface Point { x: number }
export declare namespace Point {
  interface Eq { of: Point }
}
`,
        "types.d.ts"
      );
      const read: string[] = [];
      const symbol = mod.typeChecker.getExportsOfModule(mod.moduleSymbol)[0];
      const { declarations } = symbol;
      Object.defineProperty(symbol, "declaringFiles", {
        value: declarations!.map((d) => d.getSourceFile()),
      });
      Object.defineProperty(symbol, "declarations", {
        get: () => (read.push(symbol.name), declarations),
      });
      const found = new InstanceScanner().scanModule(
        mod.typeChecker,
        mod.moduleSymbol,
        mod.resolvedPath
      );
      return { found: found.length, read: read.length > 0 };
    };
    expect(scan("What a `@derive(Eq)` would be on.")).toEqual({ found: 0, read: false });
    expect(scan("@deriving(Eq)")).toEqual({ found: 0, read: true });
  });

  it("in source: the companion a GenericDerivation will generate (it doesn't exist yet)", () => {
    const mod = createTestModule(`
import type { Eq } from "typesugar";
/** @derive(Eq, NotATypeclass) */
export interface Point { x: number }
/**
 * Docs only:
 * \`\`\`
 * @derive(Ord)
 * \`\`\`
 */
export interface Other { y: number }
`);
    const results = new InstanceScanner().scanModule(
      mod.typeChecker,
      mod.moduleSymbol,
      mod.resolvedPath
    );
    expect(results.map((r) => `${r.typeclassName}:${r.exportName}`)).toEqual(["Eq:Point.Eq"]);
  });

  it.each([
    ["the file", `"use no typesugar";`, ""],
    ["the derives of the file", `"use no typesugar derive";`, ""],
    ["the macros of the file, which the derives are", `"use no typesugar macros";`, ""],
    ["the declaration's line", "", "// @ts-no-typesugar derive"],
  ])("in source, nothing where typesugar is off for %s", (_, directive, comment) => {
    const mod = createTestModule(`${directive}
import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Point { x: number } ${comment}
/** @derive(Eq) */
export interface Other { y: number }
`);
    const scanner = new InstanceScanner();
    const results = scanner.scanModule(mod.typeChecker, mod.moduleSymbol, mod.resolvedPath);
    expect(results.map((r) => r.exportName)).toEqual(comment ? ["Other.Eq"] : []);
    const [point] = mod.program
      .getSourceFile(mod.resolvedPath)!
      .statements.filter(ts.isInterfaceDeclaration);
    const derived = derivedTypeclassesOf(mod.typeChecker, point, mod.program, () => {});
    expect(derived).toEqual([]);
  });

  it("a function whose JSDoc shows an @impl example is not an instance", () => {
    const mod = createTestModule(`
/**
 * Register an instance:
 * \`\`\`typescript
 * /** @impl Eq<Point> *\\/
 * export const pointEq = { ... };
 * \`\`\`
 */
export declare function impl<T>(desc: string, body: T): T;
`);
    const results = new InstanceScanner().scanModule(
      mod.typeChecker,
      mod.moduleSymbol,
      mod.resolvedPath
    );
    expect(results).toEqual([]);
  });
});

describe("scanDeriveCompanions: a checker failure is reported, not swallowed", () => {
  it("calls onCheckerFailure with the declaration it skipped", () => {
    const mod = createTestModule(
      `/** @derive(Eq) */\nexport interface P { x: number }\nexport const n = 1;\n`
    );
    cleanups.push(mod.cleanup);
    const sf = mod.program.getSourceFile(mod.resolvedPath)!;
    // A checker whose symbol lookup throws (CLAUDE.md: synthetic nodes and
    // checker bugs do this in production).
    const throwing = new Proxy(mod.typeChecker, {
      get(target, prop, receiver) {
        if (prop === "getSymbolAtLocation") {
          return () => {
            throw new Error("start < 0");
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const failures: string[] = [];
    const result = new InstanceScanner().scanDeriveCompanions(
      throwing,
      sf,
      mod.program,
      (node, error) => failures.push(`${node.getText()}: ${String(error)}`)
    );
    expect(result).toEqual([]);
    expect(failures).toEqual(["P: Error: start < 0"]);
  });
});

describe("every checker failure in a scan is reported, once (CLAUDE.md caught-failure rule)", () => {
  function throwingOn(checker: ts.TypeChecker, method: string): ts.TypeChecker {
    return new Proxy(checker, {
      get(target, prop, receiver) {
        if (prop === method) {
          return () => {
            throw new Error("start < 0");
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }
  function scanWith(source: string, method: string, how: "module" | "local" = "module"): string[] {
    const mod = createTestModule(source);
    const failures: string[] = [];
    const sink = (node: ts.Node, error: unknown, what: string) =>
      failures.push(`${what}: ${String(error)}`);
    const checker = throwingOn(mod.typeChecker, method);
    const scanner = new InstanceScanner();
    if (how === "module") {
      scanner.scanModule(checker, mod.moduleSymbol, mod.resolvedPath, mod.program, sink);
      // A second scan (cache cleared, same scanner) reports nothing new.
      scanner.scanModule(checker, mod.moduleSymbol, mod.resolvedPath, undefined, sink);
    } else {
      const sf = mod.program.getSourceFile(mod.resolvedPath)!;
      scanner.scanLocalFile(checker, sf, mod.program, sink);
    }
    return failures;
  }

  it("a module whose exports can't be read", () => {
    expect(scanWith(`export const n = 1;`, "getExportsOfModule")).toEqual([
      "the exports of this module: Error: start < 0",
    ]);
  });

  it("a re-export whose alias can't be followed", () => {
    expect(scanWith(`interface n {}\nexport { n as m };`, "getAliasedSymbol")).toEqual([
      "the re-export 'm' (read as declared): Error: start < 0",
    ]);
  });

  it("an instance's annotated type (TC<T>) and a derived<TC<T>>() type argument", () => {
    const src = `
import { derived } from "typesugar";
interface Eq<A> { equals(a: A, b: A): boolean }
export const eqA: Eq<number> = { equals: (a, b) => a === b };
export const eqB = derived<Eq<string>>();
`;
    expect(scanWith(src, "getTypeFromTypeNode", "local")).toEqual([
      "the type of the instance 'eqA' (matched by name only): Error: start < 0",
      "the type of the instance 'eqB' (matched by name only): Error: start < 0",
    ]);
  });

  it("a @derive'd type's companions, and a type an @impl tag names", () => {
    const src = `
import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface P { x: number }
interface Show<A> { show(a: A): string }
/** @impl Show<P> */
export const showP = { show: (p: P) => String(p.x) };
`;
    const failures = scanWith(src, "getDeclaredTypeOfSymbol");
    expect(failures).toContain("'P's @derive companions: Error: start < 0");
    expect(failures).toContain(
      "the type 'P' an @impl tag names (matched by name only): Error: start < 0"
    );
  });

  it("a keyword type an @impl tag names", () => {
    const src = `interface Show<A> { show(a: A): string }\n/** @impl Show<number> */\nexport const showN = { show: (n: number) => String(n) };`;
    // Both the intrinsic getter and the synthetic-node fallback fail: one line.
    const mod = createTestModule(src);
    const failures: string[] = [];
    const checker = new Proxy(mod.typeChecker, {
      get(target, prop, receiver) {
        if (prop === "getNumberType" || prop === "getTypeFromTypeNode") {
          return () => {
            throw new Error("boom");
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    new InstanceScanner().scanModule(
      checker,
      mod.moduleSymbol,
      mod.resolvedPath,
      mod.program,
      (_n, e, what) => failures.push(`${what}: ${String(e)}`)
    );
    expect(failures).toEqual([
      "the type 'number' an @impl tag names (matched by name only): Error: boom",
    ]);
  });
});
