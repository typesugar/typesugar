/**
 * Tests for the @opaque attribute macro (PEP-012 Wave 2)
 *
 * Tests cover:
 * - JSDoc @opaque tag parsing
 * - Interface method signature collection
 * - Companion function discovery
 * - Constructor detection (identity + constant)
 * - TypeRewriteEntry registration
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { type TypeRewriteEntry, registerTypeRewriteProvider } from "@typesugar/core";
import { opaqueAttribute, deriveOpaqueInterfaceRewrite } from "./opaque.js";
import { createMacroContext } from "@typesugar/core";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createSourceFile(content: string, fileName = "test.ts"): ts.SourceFile {
  return ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true);
}

/**
 * Create a real ts.Program from source text so we get a working TypeChecker.
 *
 * Uses a custom compiler host that re-parses source files with full JSDoc
 * support. TypeScript 5.3+ skips custom JSDoc tags (like @opaque) for .ts
 * files by default; overriding getSourceFile ensures they're in the AST.
 *
 * Returns the program, source file, and a cleanup function.
 */
function createProgramFromSource(
  source: string,
  overrides: ts.CompilerOptions = {}
): {
  program: ts.Program;
  sourceFile: ts.SourceFile;
  cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opaque-test-"));
  const filePath = path.join(tmpDir, "test.ts");
  fs.writeFileSync(filePath, source);

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    ...overrides,
  };

  const host = ts.createCompilerHost(options);
  const origGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const sf = origGetSourceFile(fileName, languageVersion, onError, shouldCreate);
    if (sf && fileName === filePath) {
      return ts.createSourceFile(fileName, sf.text, languageVersion, true);
    }
    return sf;
  };

  const program = ts.createProgram([filePath], options, host);
  const sourceFile = program.getSourceFile(filePath)!;

  return {
    program,
    sourceFile,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

/**
 * Run the @opaque macro on a source file by finding the interface with the
 * @opaque JSDoc tag and calling expand.
 */
function runOpaqueMacro(
  source: string,
  options?: ts.CompilerOptions
): TypeRewriteEntry | undefined {
  const { program, sourceFile, cleanup } = createProgramFromSource(source, options);

  try {
    // Find the interface with @opaque tag
    let targetInterface: ts.InterfaceDeclaration | undefined;
    for (const stmt of sourceFile.statements) {
      if (ts.isInterfaceDeclaration(stmt)) {
        const tags = ts.getJSDocTags(stmt);
        if (tags.some((t) => t.tagName.text === "opaque")) {
          targetInterface = stmt;
          break;
        }
      }
    }

    if (!targetInterface) {
      throw new Error("No interface with @opaque tag found in source");
    }

    // Create a transformation context via ts.transform
    let result: TypeRewriteEntry | undefined;

    const transformerFactory: ts.TransformerFactory<ts.SourceFile> = (transformContext) => {
      const ctx = createMacroContext(program, sourceFile, transformContext);

      // Create a dummy decorator node (the @opaque macro uses JSDoc, not the decorator)
      const dummyDecorator = ts.factory.createDecorator(ts.factory.createIdentifier("opaque"));

      opaqueAttribute.expand(ctx, dummyDecorator, targetInterface!, []);
      result = deriveOpaqueInterfaceRewrite(targetInterface!, sourceFile, program.getTypeChecker());

      return (sf) => sf;
    };

    ts.transform(sourceFile, [transformerFactory]);

    return result;
  } finally {
    cleanup();
  }
}

// ---------------------------------------------------------------------------
// JSDoc parsing tests
// ---------------------------------------------------------------------------

describe("@opaque JSDoc parsing", () => {
  it("extracts underlying type from @opaque tag", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
`;
    const sf = createSourceFile(source);
    const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
    const tags = ts.getJSDocTags(iface);
    const opaqueTag = tags.find((t) => t.tagName.text === "opaque");

    expect(opaqueTag).toBeDefined();
    const comment =
      typeof opaqueTag!.comment === "string"
        ? opaqueTag!.comment
        : ts.getTextOfJSDocComment(opaqueTag!.comment);
    expect(comment?.trim()).toBe("A | null");
  });

  it("extracts complex underlying types", () => {
    const source = `
/** @opaque { ok: true; value: T } | { ok: false; error: E } */
export interface Result<T, E> {
  map<B>(f: (a: T) => B): Result<B, E>;
}
`;
    const sf = createSourceFile(source);
    const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
    const tags = ts.getJSDocTags(iface);
    const opaqueTag = tags.find((t) => t.tagName.text === "opaque");
    const comment =
      typeof opaqueTag!.comment === "string"
        ? opaqueTag!.comment
        : ts.getTextOfJSDocComment(opaqueTag!.comment);
    expect(comment?.trim()).toContain("ok: true");
  });
});

// ---------------------------------------------------------------------------
// Method collection tests
// ---------------------------------------------------------------------------

describe("@opaque method collection", () => {
  it("collects method signatures from interface", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  getOrElse(defaultValue: () => A): A;
}
`;
    const sf = createSourceFile(source);
    const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
    const methods: string[] = [];
    for (const member of iface.members) {
      if (ts.isMethodSignature(member) && member.name && ts.isIdentifier(member.name)) {
        methods.push(member.name.text);
      }
    }
    expect(methods).toEqual(["map", "flatMap", "getOrElse"]);
  });

  it("ignores property signatures", () => {
    const source = `
/** @opaque number */
export interface Meters {
  readonly value: number;
  add(other: Meters): Meters;
}
`;
    const sf = createSourceFile(source);
    const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
    const methods: string[] = [];
    for (const member of iface.members) {
      if (ts.isMethodSignature(member) && member.name && ts.isIdentifier(member.name)) {
        methods.push(member.name.text);
      }
    }
    expect(methods).toEqual(["add"]);
  });
});

// ---------------------------------------------------------------------------
// Full macro integration tests (need real Program + TypeChecker)
// ---------------------------------------------------------------------------

describe("@opaque macro — registry population", () => {
  it("registers a TypeRewriteEntry for Option<A>", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  getOrElse(defaultValue: () => A): A;
}

export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function flatMap<A, B>(o: Option<A>, f: (a: A) => Option<B>): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function getOrElse<A>(o: Option<A>, defaultValue: () => A): A {
  return (o as any) === null ? defaultValue() : (o as any);
}

export function Some<A>(a: A): Option<A> {
  return a as unknown as Option<A>;
}

export const None: Option<never> = null as unknown as Option<never>;
`;

    const entry = runOpaqueMacro(source);

    expect(entry).toBeDefined();
    expect(entry!.typeName).toBe("Option");
    expect(entry!.underlyingTypeText).toBe("A | null");
    expect(entry!.transparent).toBe(true);
  });

  it("matches interface methods to companion functions", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  getOrElse(defaultValue: () => A): A;
}

export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function flatMap<A, B>(o: Option<A>, f: (a: A) => Option<B>): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function getOrElse<A>(o: Option<A>, defaultValue: () => A): A {
  return (o as any) === null ? defaultValue() : (o as any);
}
`;

    const entry = runOpaqueMacro(source);

    expect(entry).toBeDefined();
    expect(entry!.methods).toBeDefined();
    expect(entry!.methods!.get("map")).toBe("map");
    expect(entry!.methods!.get("flatMap")).toBe("flatMap");
    expect(entry!.methods!.get("getOrElse")).toBe("getOrElse");
    expect(entry!.methods!.size).toBe(3);
  });

  it("only matches methods that have companion functions", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  missingMethod(): void;
}

export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function flatMap<A, B>(o: Option<A>, f: (a: A) => Option<B>): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}
`;

    const entry = runOpaqueMacro(source);

    expect(entry!.methods!.size).toBe(2);
    expect(entry!.methods!.has("map")).toBe(true);
    expect(entry!.methods!.has("flatMap")).toBe(true);
    expect(entry!.methods!.has("missingMethod")).toBe(false);
  });

  it("detects identity constructors (PascalCase functions returning the type)", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}

export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function Some<A>(a: A): Option<A> {
  return a as unknown as Option<A>;
}
`;

    const entry = runOpaqueMacro(source);

    expect(entry!.constructors).toBeDefined();
    expect(entry!.constructors!.get("Some")).toEqual({ kind: "identity" });
  });

  // An erasure is made only where the value is proven the same at run time.
  it("leaves a constructor that does more than return its argument a call", () => {
    const entry = runOpaqueMacro(`
/** @opaque number */
export interface Meters {
  readonly value: number;
}

export function Meters(n: number): Meters {
  return (n as unknown) as Meters;
}
export function Cast(n: number): Meters {
  return <Meters>(<unknown>n)!;
}
export function Validated(n: number): Meters {
  if (n < 0) throw new Error("negative");
  return n as unknown as Meters;
}
export function Rounded(n: number): Meters {
  n = Math.round(n);
  return n as unknown as Meters;
}
export function Defaulted(n: number = 5): Meters {
  return n as unknown as Meters;
}
export function Logged(n: number, log = console.log("made")): Meters {
  return n as unknown as Meters;
}
export function Bumped(n: number): Meters {
  return n++ as unknown as Meters;
}
export function Destructured({ n }: { n: number }): Meters {
  return n as unknown as Meters;
}
export function Rest(...n: number[]): Meters {
  return n as unknown as Meters;
}
export function Parsed(s: string): Meters {
  return parseFloat(s) as unknown as Meters;
}
export function Clamped(n: number): Meters {
  if (n < 0) return 0 as unknown as Meters;
  return n as unknown as Meters;
}
export function Either(n: number): Meters;
export function Either(s: string): Meters;
export function Either(x: number | string): Meters {
  return Number(x) as unknown as Meters;
}
export declare function Ambient(n: number): Meters;
`);

    expect([...entry!.constructors!.keys()].sort()).toEqual(["Cast", "Meters"]);
  });

  // With no body to read, a constructor is erased only when it knows nothing
  // about its argument, and so has nothing to convert or check.
  it("reads the signature of a constructor that has no body", () => {
    const proven = (type: string, constructors: string, options?: ts.CompilerOptions) => {
      const got = runOpaqueMacro(`${type}\n${constructors}`, options);
      return [...(got!.constructors?.keys() ?? [])].sort();
    };
    const on = (representation: string) =>
      `/** @opaque ${representation} */\nexport interface W<A = 0> { readonly it?: A; }`;
    const constructors = `
export declare function Some<T>(a: T): W<T>;
export declare function Constrained<T extends string>(a: T): W<T>;
export declare function OfNullable<T>(a: T | null): W<T>;
export declare function OrUndefined<T>(a?: T): W<T>;
export declare function List<T>(a: T[]): W<T>;
export declare function Rest<T>(...a: T[]): W<T>;
export declare function Two<T>(a: T, unit: string): W<T>;
export declare function Checked<T>(a: T): W<T> | null;
export declare function Other<T>(a: T): W<string>;
export declare function Swapped<T, U>(a: T): W<U>;
export declare function Num(n: number): W<number>;
export declare function Anything(n: any): W<any>;
export declare function Over<T>(a: T): W<T>;
export declare function Over(s: string): W<string>;`;
    for (const options of [undefined, { strict: false, strictNullChecks: false }]) {
      expect(proven(on("A | null"), constructors, options)).toEqual(["Some"]);
      expect(proven(on("A"), constructors, options)).toEqual(["Some"]);
      // Something was made of the argument, or could have been.
      expect(proven(on("A[]"), constructors, options)).toEqual([]);
      expect(proven(on("{ value: A }"), constructors, options)).toEqual([]);
      expect(proven(on("unknown"), constructors, options)).toEqual([]);
      expect(proven(on("any"), constructors, options)).toEqual([]);
    }
    // A number can be rounded, clamped or refused: the signature is the same.
    expect(
      proven(
        "/** @opaque number */\nexport interface Meters { add(o: Meters): Meters; }",
        `export declare function Meters(n: number): Meters;
export declare function FromText(s: string): Meters;`
      )
    ).toEqual([]);
  });

  it("replaces a constant only by a literal", () => {
    const entry = runOpaqueMacro(`
/** @opaque number | string | boolean | null | undefined */
export interface M { readonly it?: number; }
export function M(n: number): M { return n as unknown as M; }
declare const env: number;
export const Nil: M = null as unknown as M;
export const Undef = undefined as unknown as M;
export const Yes = true as unknown as M;
export const Answer = 42 as unknown as M;
export const Below = -1.5 as unknown as M;
export const Quoted = 'it\\'s "so"' as unknown as M;
export const Five: M = M(5);
export const Sum = (2 + 3) as unknown as M;
export const Env = env as unknown as M;
export const Stamp = new Date() as unknown as M;
`);
    const constants = [...entry!.constructors!].filter(([, c]) => c.kind === "constant");
    expect(Object.fromEntries(constants.map(([name, c]) => [name, c.value]))).toEqual({
      Nil: "null",
      Undef: "undefined",
      Yes: "true",
      Answer: "42",
      Below: "-1.5",
      Quoted: JSON.stringify(`it's "so"`),
    });
  });

  it("takes `value` for the representation only when its type is that", () => {
    const erased = (representation: string, value: string, before = "") =>
      runOpaqueMacro(
        `${before}\n/** @opaque ${representation} */\nexport interface W<A> { ${value}; }`
      )!.accessors?.has("value") ?? false;
    expect(erased("number", "value: number")).toBe(true);
    expect(erased("A | null", "readonly value: A | null")).toBe(true);
    expect(erased("A[]", "value: readonly A[]")).toBe(true);
    expect(erased("readonly A[]", "value: readonly A[]")).toBe(true);
    expect(erased("Record<string, A>", "value: Record<string, A>")).toBe(true);
    expect(
      erased("{ x: number; y?: A }", "value: P<A>", "interface P<T> { x: number; y?: T }")
    ).toBe(true);
    expect(erased("(a: A) => number", "value: F<A>", "type F<T> = (t: T) => number;")).toBe(true);
    expect(erased("{ value: A }", "value: { value: A }")).toBe(true);
    expect(erased("boolean | null", "value: null | boolean")).toBe(true);

    expect(erased("{ value: number; currency: string }", "value: number")).toBe(false);
    expect(erased("{ value: string; unit: string }", "readonly value: string")).toBe(false);
    expect(erased("string", "readonly value: number")).toBe(false);
    expect(erased("A | null", "readonly value: A")).toBe(false);
    expect(erased("number", "readonly value: any")).toBe(false);
    expect(erased("A | undefined", "value?: A")).toBe(true);
    expect(erased("A | null", "value?: A")).toBe(false);
    // Its own `value`, or the representation's: either has the type.
    const tree = "interface Tree { value: Tree | null }";
    expect(erased("Tree | null", "value: Tree | null", tree)).toBe(false);
    expect(erased("Tree", "value: Tree", "interface Tree { value: Tree }")).toBe(false);
  });

  it("detects constant constructors (exported const values of the type)", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}

export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export const None: Option<never> = null as unknown as Option<never>;
`;

    const entry = runOpaqueMacro(source);

    expect(entry!.constructors).toBeDefined();
    expect(entry!.constructors!.get("None")).toBeDefined();
    expect(entry!.constructors!.get("None")!.kind).toBe("constant");
    expect(entry!.constructors!.get("None")!.value).toBe("null");
  });

  it("sets sourceModule from the file path", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}

export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return null as any;
}
`;

    const entry = runOpaqueMacro(source);

    expect(entry!.sourceModule).toBeDefined();
    expect(entry!.sourceModule!.length).toBeGreaterThan(0);
  });

  it("sets declarationFile so erasure can match by resolved symbol (ledger, deep review #3)", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
`;
    const entry = runOpaqueMacro(source);
    expect(entry!.declarationFile).toBeDefined();
    expect(entry!.declarationFile!.endsWith(".ts")).toBe(true);
  });

  it("handles interface with no companion functions gracefully", () => {
    const source = `
/** @opaque number */
export interface Meters {
  add(other: Meters): Meters;
  toNumber(): number;
}
`;

    const entry = runOpaqueMacro(source);

    expect(entry).toBeDefined();
    expect(entry!.typeName).toBe("Meters");
    expect(entry!.underlyingTypeText).toBe("number");
    expect(entry!.methods).toBeUndefined();
  });

  it("handles full Option example with all features", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  fold<B>(onNone: () => B, onSome: (a: A) => B): B;
  getOrElse(defaultValue: () => A): A;
  filter(predicate: (a: A) => boolean): Option<A>;
}

export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function flatMap<A, B>(o: Option<A>, f: (a: A) => Option<B>): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function fold<A, B>(o: Option<A>, onNone: () => B, onSome: (a: A) => B): B {
  return (o as any) === null ? onNone() : onSome(o as any);
}

export function getOrElse<A>(o: Option<A>, defaultValue: () => A): A {
  return (o as any) === null ? defaultValue() : (o as any);
}

export function filter<A>(o: Option<A>, predicate: (a: A) => boolean): Option<A> {
  return (o as any) === null ? null as any : predicate(o as any) ? o : null as any;
}

export function Some<A>(a: A): Option<A> {
  return a as unknown as Option<A>;
}

export const None: Option<never> = null as unknown as Option<never>;

export function isSome<A>(o: Option<A>): boolean {
  return (o as any) !== null;
}
`;

    const entry = runOpaqueMacro(source);

    expect(entry).toBeDefined();
    expect(entry!.typeName).toBe("Option");
    expect(entry!.underlyingTypeText).toBe("A | null");
    expect(entry!.transparent).toBe(true);

    // Methods
    expect(entry!.methods!.size).toBe(5);
    expect(entry!.methods!.get("map")).toBe("map");
    expect(entry!.methods!.get("flatMap")).toBe("flatMap");
    expect(entry!.methods!.get("fold")).toBe("fold");
    expect(entry!.methods!.get("getOrElse")).toBe("getOrElse");
    expect(entry!.methods!.get("filter")).toBe("filter");

    // Constructors
    expect(entry!.constructors).toBeDefined();
    expect(entry!.constructors!.get("Some")).toEqual({ kind: "identity" });
    expect(entry!.constructors!.get("None")).toBeDefined();
    expect(entry!.constructors!.get("None")!.kind).toBe("constant");
  });

  it("detects identity accessors from property signatures (value)", () => {
    const source = `
/** @opaque A | null */
export interface Option<A> {
  readonly value: A | null;
  map<B>(f: (a: A) => B): Option<B>;
}

export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return (o as any) === null ? null as any : f(o as any);
}

export function Some<A>(a: A): Option<A> {
  return a as unknown as Option<A>;
}
`;

    const entry = runOpaqueMacro(source);

    expect(entry).toBeDefined();
    expect(entry!.accessors).toBeDefined();
    expect(entry!.accessors!.get("value")).toEqual({ kind: "identity" });
  });

  it("does not register non-value properties as accessors", () => {
    const source = `
/** @opaque number */
export interface Meters {
  readonly raw: number;
  add(other: Meters): Meters;
}

export function add(a: Meters, b: Meters): Meters {
  return ((a as any) + (b as any)) as any;
}
`;

    const entry = runOpaqueMacro(source);

    expect(entry).toBeDefined();
    // Only "value" is auto-detected as an identity accessor
    expect(entry!.accessors).toBeUndefined();
  });

  it("does not treat ALL_CAPS constants as constructors", () => {
    const source = `
/** @opaque number */
export interface Score {
  add(other: Score): Score;
}

export function add(a: Score, b: Score): Score {
  return ((a as any) + (b as any)) as any;
}

export function MakeScore(n: number): Score {
  return n as unknown as Score;
}

export const MAX_RETRIES: Score = 3 as unknown as Score;
export const DEFAULT_VALUE: Score = 0 as unknown as Score;
export const API_KEY: Score = 999 as unknown as Score;
`;

    const entry = runOpaqueMacro(source);

    expect(entry).toBeDefined();
    expect(entry!.constructors?.has("MakeScore")).toBe(true);
    expect(entry!.constructors?.has("MAX_RETRIES")).toBeFalsy();
    expect(entry!.constructors?.has("DEFAULT_VALUE")).toBeFalsy();
    expect(entry!.constructors?.has("API_KEY")).toBeFalsy();
  });
});

// ---------------------------------------------------------------------------
// sourceModule is the declaring file, never a specifier guessed from its path
// ---------------------------------------------------------------------------

describe("sourceModule", () => {
  it("is the declaring file's path, even in a packages/<x>/src layout (PR #116 review)", () => {
    // A user monorepo's packages/app/src/opt.ts is not "@typesugar/app/opt":
    // the transformer resolves each consumer's specifier for this file.
    const entry = runOpaqueMacro(`
/** @opaque A | null */
export interface Opt<A> { map<B>(f: (a: A) => B): Opt<B>; }
export function map<A, B>(o: Opt<A>, f: (a: A) => B): Opt<B> { return null as any; }
`);
    expect(entry!.sourceModule).toBe(entry!.declarationFile);
    expect(entry!.sourceModule).not.toMatch(/^@typesugar\//);
  });
});

// ---------------------------------------------------------------------------
// A declaration the index has no entry for is reported, not skipped silently
// ---------------------------------------------------------------------------

describe("@opaque declaration missing from the type-rewrite index", () => {
  function expandWithProvider(
    source: string,
    derive: (d: ts.Node, program: ts.Program) => TypeRewriteEntry | undefined
  ): string[] {
    const { program, sourceFile, cleanup } = createProgramFromSource(source);
    const unregister = registerTypeRewriteProvider({ name: "test", derive });
    try {
      const target = sourceFile.statements.find(ts.isInterfaceDeclaration)!;
      let messages: string[] = [];
      ts.transform(sourceFile, [
        (transformContext) => {
          const ctx = createMacroContext(program, sourceFile, transformContext);
          opaqueAttribute.expand(
            ctx,
            ts.factory.createDecorator(ts.factory.createIdentifier("opaque")),
            target,
            []
          );
          messages = ctx.getDiagnostics().map((d) => d.message);
          return (sf) => sf;
        },
      ]);
      return messages;
    } finally {
      unregister();
      cleanup();
    }
  }
  const SOURCE = `
/** @opaque A | null */
export interface Opt<A> { map<B>(f: (a: A) => B): Opt<B>; }
export function map<A, B>(o: Opt<A>, f: (a: A) => B): Opt<B> { return null as any; }
`;

  it("warns when providers are registered but none indexed the declaration", () => {
    const messages = expandWithProvider(SOURCE, () => undefined);
    expect(messages.some((m) => /'Opt' was not indexed/.test(m))).toBe(true);
  });

  it("is silent when the declaration is indexed", () => {
    const messages = expandWithProvider(SOURCE, (d, program) =>
      ts.isInterfaceDeclaration(d)
        ? deriveOpaqueInterfaceRewrite(d, d.getSourceFile(), program.getTypeChecker())
        : undefined
    );
    expect(messages).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Companions exported through an export list
// ---------------------------------------------------------------------------

describe("companions exported through an export list", () => {
  it("finds methods and constructors exported by `export { ... }`, under the exported name", () => {
    const entry = runOpaqueMacro(`
/** @opaque A | null */
export interface Opt<A> { map<B>(f: (a: A) => B): Opt<B>; }
function mapImpl<A, B>(o: Opt<A>, f: (a: A) => B): Opt<B> { return null as any; }
function SomeImpl<A>(a: A): Opt<A> { return a as unknown as Opt<A>; }
const NoneImpl: Opt<never> = null as unknown as Opt<never>;
export { mapImpl as map, SomeImpl as Some, NoneImpl as None };
`);
    expect(entry!.methods?.get("map")).toBe("map");
    expect(entry!.constructors?.get("Some")).toEqual({ kind: "identity" });
    expect(entry!.constructors?.get("None")).toEqual({ kind: "constant", value: "null" });
    expect(entry!.constructors?.has("SomeImpl")).toBeFalsy();
  });
});

// ---------------------------------------------------------------------------
// isConstructorLike heuristic (tested via macro behavior)
// ---------------------------------------------------------------------------

describe("isConstructorLike heuristic", () => {
  it("accepts PascalCase names: Some, None, Left, Right", () => {
    for (const name of ["Some", "None", "Left", "Right"]) {
      const source = `
/** @opaque number */
export interface Wrap {
  unwrap(): number;
}

export function ${name}(n: number): Wrap {
  return n as unknown as Wrap;
}
`;
      const entry = runOpaqueMacro(source);
      expect(entry!.constructors?.has(name)).toBe(true);
    }
  });

  it("rejects ALL_CAPS names: MAX_RETRIES, DEFAULT_VALUE, API_KEY", () => {
    for (const name of ["MAX_RETRIES", "DEFAULT_VALUE", "API_KEY"]) {
      const source = `
/** @opaque number */
export interface Wrap {
  unwrap(): number;
}

export const ${name}: Wrap = 0 as unknown as Wrap;
`;
      const entry = runOpaqueMacro(source);
      expect(entry!.constructors?.has(name)).toBeFalsy();
    }
  });
});
