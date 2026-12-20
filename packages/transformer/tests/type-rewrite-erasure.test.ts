/**
 * PEP-012 Wave 3: Type rewrite method erasure tests.
 *
 * Verifies the transformer rewrites method calls on @opaque types
 * to standalone function calls using the type rewrite registry.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as ts from "typescript";
import { transformCode, TransformationPipeline } from "../src/pipeline.js";
import { transformWithDecls, DECLS_FILE } from "./opaque-fixture.js";
import { type TypeRewriteEntry } from "@typesugar/core";
import { provideTypeRewrite } from "../../../tests/helpers/type-rewrites.js";
import { withoutErasureAssertions as shape } from "../../../tests/helpers/erasure.js";

beforeEach(() => {});

afterEach(() => {});

function registerOptionType(declarationFile: string = DECLS_FILE): void {
  provideTypeRewrite({
    typeName: "Option",
    sourceModule: "@typesugar/fp/data/option",
    declarationFile,
    underlyingTypeText: "T | null",
    methods: new Map([
      ["map", "map"],
      ["flatMap", "flatMap"],
      ["getOrElse", "getOrElse"],
      ["filter", "filter"],
    ]),
    constructors: new Map([
      ["Some", { kind: "identity" }],
      ["None", { kind: "constant", value: "null" }],
    ]),
    accessors: new Map([["value", { kind: "identity" }]]),
    transparent: true,
  });
}

describe("PEP-012 Wave 3: type rewrite method erasure", () => {
  it("rewrites x.method(args) to method(x, args) for registered types", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
}
declare function Some<A>(a: A): Option<A>;
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
const result = Some(5).map(n => n * 2);
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-basic.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // Some(5) is also erased by constructor erasure (Wave 4), so expect map(5, ...).
    // The fixture's own `declare function map(...)` collides by name with the
    // imported standalone function, so ctx.ensureImport aliases it (conflict-safe
    // reference hygiene) rather than emitting a duplicate-identifier import.
    expect(shape(result.code)).toContain("__map_ts0__(5,");
    expect(shape(result.code)).not.toMatch(/\.map\(/);
  });

  it("rewrites chained method calls", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  filter(pred: (a: A) => boolean): Option<A>;
}
declare function Some<A>(a: A): Option<A>;
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
declare function filter<A>(o: Option<A>, pred: (a: A) => boolean): Option<A>;
const result = Some(5).map(n => n * 2).filter(n => n > 5);
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-chain.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // Some(5) erased to 5 (Wave 4), methods erased to function calls (Wave 3).
    // Both `map` and `filter` collide with the fixture's own `declare function`s,
    // so ctx.ensureImport aliases both.
    expect(shape(result.code)).toContain("__filter_ts0__(__map_ts1__(5,");
    expect(shape(result.code)).not.toMatch(/\.map\(/);
    expect(shape(result.code)).not.toMatch(/\.filter\(/);
  });

  it("does not rewrite methods not in the registry methods map", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  toString(): string;
}
declare function Some<A>(a: A): Option<A>;
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
const result = Some(5).toString();
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-no-match.ts");
    // toString is NOT in the methods map, so it should not be rewritten
    expect(shape(result.code)).toContain(".toString()");
  });

  it("does not rewrite when the type is not in the registry", () => {
    // Don't register anything

    const code = `
interface MyType {
  doStuff(): void;
}
declare const x: MyType;
x.doStuff();
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-unregistered.ts");
    expect(shape(result.code)).toContain(".doStuff()");
  });

  it("handles generic type name stripping (Option<number> → Option)", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
declare const opt: Option<number>;
const result = opt.map(n => n + 1);
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-generic.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // `map` collides with the fixture's own `declare function map`, so
    // ctx.ensureImport aliases it.
    expect(shape(result.code)).toContain("__map_ts0__(opt");
    expect(shape(result.code)).not.toMatch(/\.map\(/);
  });

  it("preserves existing extension method behavior for non-registry types", () => {
    registerOptionType();

    const code = `
declare function clamp(x: number, lo: number, hi: number): number;
const result = (42).clamp(0, 100);
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-existing-ext.ts");
    // The clamp extension should still work via the existing path (not the type rewrite registry)
    // number is not in the type rewrite registry, so it falls through
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
  });

  it("injects import declaration when function is not already imported", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
declare function Some<A>(a: A): Option<A>;
const result = Some(5).map(n => n * 2);
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-import-inject.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // Some(5) erased to 5, map injected as standalone call
    expect(shape(result.code)).toContain("map(5,");
    // In this test, map is not declared as a function, so the import should be injected
    expect(shape(result.code)).toContain("@typesugar/fp/data/option");
  });

  it("does not duplicate import when function is already imported", () => {
    registerOptionType();

    const code = `
import { map } from "@typesugar/fp/data/option";
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
declare function Some<A>(a: A): Option<A>;
const result = Some(5).map(n => n * 2);
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-no-dup-import.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(shape(result.code)).toContain("map(5,");
    // Count occurrences of the import — should be exactly 1
    const importMatches = shape(result.code).match(/@typesugar\/fp\/data\/option/g);
    expect(importMatches?.length).toBe(1);
  });

  it("groups multiple injected imports by module", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  filter(pred: (a: A) => boolean): Option<A>;
}
declare function Some<A>(a: A): Option<A>;
const a = Some(5).map(n => n * 2);
const b = Some(10).filter(n => n > 3);
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-grouped-imports.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // Some() erased by constructor erasure
    expect(shape(result.code)).toContain("map(5,");
    expect(shape(result.code)).toContain("filter(10,");
    // Both map and filter should be in one import from the same module
    const importMatches = shape(result.code).match(/@typesugar\/fp\/data\/option/g);
    expect(importMatches?.length).toBe(1);
  });

  it("rewrites method with multiple arguments", () => {
    provideTypeRewrite({
      typeName: "List",
      sourceModule: "@typesugar/fp/data/list",
      declarationFile: DECLS_FILE,
      underlyingTypeText: "Array<T>",
      methods: new Map([["foldLeft", "foldLeft"]]),
    });

    const code = `
interface List<A> {
  foldLeft<B>(init: B, f: (acc: B, a: A) => B): B;
}
declare function foldLeft<A, B>(list: List<A>, init: B, f: (acc: B, a: A) => B): B;
declare const xs: List<number>;
const sum = xs.foldLeft(0, (acc, n) => acc + n);
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-multi-args.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // `foldLeft` collides with the fixture's own `declare function foldLeft`,
    // so ctx.ensureImport aliases it.
    expect(shape(result.code)).toContain("__foldLeft_ts0__(xs, 0,");
    expect(shape(result.code)).not.toMatch(/\.foldLeft\(/);
  });

  it("rewrites when method maps to a different function name", () => {
    provideTypeRewrite({
      typeName: "IO",
      sourceModule: "@typesugar/fp/io",
      declarationFile: DECLS_FILE,
      underlyingTypeText: "() => T",
      methods: new Map([["run", "unsafeRunSync"]]),
    });

    const code = `
interface IO<A> {
  run(): A;
}
declare function unsafeRunSync<A>(io: IO<A>): A;
declare const io: IO<number>;
const value = io.run();
    `.trim();

    const result = transformWithDecls(code, "type-rewrite-renamed.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // `unsafeRunSync` collides with the fixture's own `declare function
    // unsafeRunSync`, so ctx.ensureImport aliases it.
    expect(shape(result.code)).toContain("__unsafeRunSync_ts0__(io)");
    expect(shape(result.code)).not.toMatch(/\.run\(/);
  });
});

// ---------------------------------------------------------------------------
// PEP-012 Wave 4: Constructor erasure
// ---------------------------------------------------------------------------

describe("PEP-012 Wave 4: constructor erasure", () => {
  it("erases identity constructor: Some(5) → 5", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
declare function Some<A>(a: A): Option<A>;
const result = Some(5);
    `.trim();

    const result = transformWithDecls(code, "ctor-identity.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(shape(result.code)).toContain("const result = 5");
    expect(shape(result.code)).not.toContain("Some(");
    // The expanded code keeps the declared type (PEP-060 item 3 W2). The
    // entry's `T | null` names no parameter of `Option<A>`, so there is no
    // `satisfies` half.
    expect(result.code).toContain("const result = (5 as unknown as Option<number>)");
  });

  it("erases identity constructor with expression argument: Some(x + 1) → x + 1", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
declare function Some<A>(a: A): Option<A>;
declare const x: number;
const result = Some(x + 1);
    `.trim();

    const result = transformWithDecls(code, "ctor-identity-expr.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(shape(result.code)).toContain("x + 1");
    expect(shape(result.code)).not.toContain("Some(");
  });

  it("erases constant constructor reference: None → null", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
declare const None: Option<never>;
const result = None;
    `.trim();

    const result = transformWithDecls(code, "ctor-constant.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(shape(result.code)).toContain("const result = null");
    expect(shape(result.code)).not.toMatch(/\bNone\b.*=/);
  });

  it("does not erase constructors for unregistered types", () => {
    registerOptionType();

    const code = `
declare function MyWrapper(x: number): number;
const result = MyWrapper(42);
    `.trim();

    const result = transformWithDecls(code, "ctor-unregistered.ts");
    expect(shape(result.code)).toContain("MyWrapper(42)");
  });
});

// ---------------------------------------------------------------------------
// PEP-012 Wave 4: Accessor erasure
// ---------------------------------------------------------------------------

describe("PEP-012 Wave 4: accessor erasure", () => {
  it("erases identity accessor: x.value → x", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  readonly value: A;
  map<B>(f: (a: A) => B): Option<B>;
}
declare const opt: Option<number>;
const result = opt.value;
    `.trim();

    const result = transformWithDecls(code, "accessor-identity.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(shape(result.code)).toContain("const result = opt");
    expect(shape(result.code)).not.toContain(".value");
  });

  it("does not erase unregistered property accesses", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  readonly value: A;
  map<B>(f: (a: A) => B): Option<B>;
}
declare const opt: Option<number>;
const result = opt.toString();
    `.trim();

    const result = transformWithDecls(code, "accessor-unregistered.ts");
    // toString is not an accessor in the registry, so it should remain
    expect(shape(result.code)).toContain(".toString()");
  });

  it("does not erase accessor when used as method call callee", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
declare const opt: Option<number>;
const result = opt.map(n => n + 1);
    `.trim();

    const result = transformWithDecls(code, "accessor-not-method.ts");
    // .map() is a method call, should be rewritten via method erasure not accessor
    // erasure. `map` collides with the fixture's own `declare function map`, so
    // ctx.ensureImport aliases it.
    expect(shape(result.code)).toContain("__map_ts0__(opt");
  });
});

// ---------------------------------------------------------------------------
// PEP-012 Wave 4: End-to-end pipeline test
// ---------------------------------------------------------------------------

describe("PEP-012 Wave 4: end-to-end pipeline", () => {
  it("full pipeline: Some(5).map(f).getOrElse(() => 0) → getOrElse(map(5, f), () => 0)", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  getOrElse(defaultValue: () => A): A;
}
declare function Some<A>(a: A): Option<A>;
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
declare function getOrElse<A>(o: Option<A>, defaultValue: () => A): A;
const f = (n: number) => n * 2;
const result = Some(5).map(f).getOrElse(() => 0);
    `.trim();

    const result = transformWithDecls(code, "e2e-pipeline.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    // Some(5) should be erased to 5
    // .map(f) on that should become map(5, f)
    // .getOrElse(() => 0) should become getOrElse(map(5, f), () => 0)
    // Both `map` and `getOrElse` collide with the fixture's own `declare
    // function`s, so ctx.ensureImport aliases both.
    expect(shape(result.code)).toContain("__getOrElse_ts0__(__map_ts1__(5,");
    expect(shape(result.code)).not.toContain("Some(");
    expect(shape(result.code)).not.toMatch(/\.map\(/);
    expect(shape(result.code)).not.toMatch(/\.getOrElse\(/);
  });

  it("None propagates through pipeline: None should become null", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  getOrElse(defaultValue: () => A): A;
}
declare const None: Option<never>;
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
declare function getOrElse<A>(o: Option<A>, defaultValue: () => A): A;
const result = None;
    `.trim();

    const result = transformWithDecls(code, "e2e-none.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(shape(result.code)).toContain("const result = null");
  });

  it("combined constructor + method erasure in complex expression", () => {
    registerOptionType();

    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  filter(pred: (a: A) => boolean): Option<A>;
  getOrElse(defaultValue: () => A): A;
}
declare function Some<A>(a: A): Option<A>;
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
declare function flatMap<A, B>(o: Option<A>, f: (a: A) => Option<B>): Option<B>;
declare function filter<A>(o: Option<A>, pred: (a: A) => boolean): Option<A>;
declare function getOrElse<A>(o: Option<A>, defaultValue: () => A): A;
const result = Some(10).map(n => n * 2).filter(n => n > 5).getOrElse(() => 0);
    `.trim();

    const result = transformWithDecls(code, "e2e-complex.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    // Some(10) → 10, then chained method erasure. `map`/`filter`/`getOrElse`
    // all collide with the fixture's own `declare function`s, so
    // ctx.ensureImport aliases all three.
    expect(shape(result.code)).toContain("__getOrElse_ts0__(__filter_ts1__(__map_ts2__(10,");
    expect(shape(result.code)).not.toContain("Some(");
    expect(shape(result.code)).not.toMatch(/\.map\(/);
    expect(shape(result.code)).not.toMatch(/\.filter\(/);
    expect(shape(result.code)).not.toMatch(/\.getOrElse\(/);
  });
});

// ---------------------------------------------------------------------------
// PEP-030 Wave 1: Type identity normalization for cross-module imports
// ---------------------------------------------------------------------------

describe("PEP-030 Wave 1: type identity normalization", () => {
  it("rewrites method call when type is imported from another module", () => {
    registerOptionType("/test/option-def.ts");

    // Simulate a multi-file project where Option is defined in another module.
    // When TypeScript resolves a type from another file, typeToString may emit
    // import("./option-def").Option<number> instead of just Option<number>.
    const optionDefFile = "/test/option-def.ts";
    const mainFile = "/test/main.ts";

    const files = new Map<string, string>();
    files.set(
      optionDefFile,
      [
        "export interface Option<A> {",
        "  map<B>(f: (a: A) => B): Option<B>;",
        "  flatMap<B>(f: (a: A) => Option<B>): Option<B>;",
        "}",
        "export declare function Some<A>(a: A): Option<A>;",
        "export declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;",
      ].join("\n")
    );
    files.set(
      mainFile,
      [
        'import { Option, Some, map } from "./option-def";',
        "const result = Some(5).map(n => n * 2);",
      ].join("\n")
    );

    const pipeline = new TransformationPipeline(
      {
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: false,
        skipLibCheck: true,
        skipDefaultLibCheck: true,
      },
      Array.from(files.keys()),
      {
        readFile: (f) => files.get(f) ?? ts.sys.readFile(f),
        fileExists: (f) => files.has(f) || ts.sys.fileExists(f),
      }
    );

    const result = pipeline.transform(mainFile);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    // The method call should be rewritten even though the type comes from
    // another module (where typeToString might emit import("./option-def").Option).
    // The file already imports `map` from "./option-def" (a different module
    // than the registered sourceModule), so ctx.ensureImport aliases the
    // type-rewrite import rather than emitting a same-name import from two
    // different modules (which would be a duplicate-identifier error).
    expect(shape(result.code)).toContain("__map_ts0__(");
    expect(shape(result.code)).not.toMatch(/\.map\(/);
  });

  it("rewrites accessor when type is imported from another module", () => {
    registerOptionType("/test/option-def2.ts");

    const optionDefFile = "/test/option-def2.ts";
    const mainFile = "/test/main2.ts";

    const files = new Map<string, string>();
    files.set(
      optionDefFile,
      [
        "export interface Option<A> {",
        "  readonly value: A;",
        "  map<B>(f: (a: A) => B): Option<B>;",
        "}",
        "export declare const opt: Option<number>;",
      ].join("\n")
    );
    files.set(
      mainFile,
      ['import { Option, opt } from "./option-def2";', "const result = opt.value;"].join("\n")
    );

    const pipeline = new TransformationPipeline(
      {
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: false,
        skipLibCheck: true,
        skipDefaultLibCheck: true,
      },
      Array.from(files.keys()),
      {
        readFile: (f) => files.get(f) ?? ts.sys.readFile(f),
        fileExists: (f) => files.has(f) || ts.sys.fileExists(f),
      }
    );

    const result = pipeline.transform(mainFile);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    // The accessor should be erased to the receiver even when the type
    // is imported from another module
    expect(shape(result.code)).toContain("const result = opt");
    expect(shape(result.code)).not.toContain(".value");
  });

  it("handles symbol name fallback for registered types", () => {
    registerOptionType();

    // Test that even without import() prefix, the symbol name fallback works
    // by using a type alias that might confuse typeToString
    const code = `
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
declare const opt: Option<number>;
const result = opt.map(n => n + 1);
    `.trim();

    const result = transformWithDecls(code, "type-identity-symbol.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // `map` collides with the fixture's own `declare function map`, so
    // ctx.ensureImport aliases it.
    expect(shape(result.code)).toContain("__map_ts0__(opt");
    expect(shape(result.code)).not.toMatch(/\.map\(/);
  });
});
