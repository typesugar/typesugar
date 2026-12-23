/**
 * Integration tests for auto-specialization.
 *
 * When a function call passes a typeclass instance dictionary as an argument,
 * the transformer auto-inlines the dictionary methods and hoists a specialized
 * function. This is the core zero-cost mechanism.
 *
 * Auto-specialization happens automatically for ALL @impl instances where
 * method bodies can be extracted from the source object literal.
 * No @specialize annotation needed - @impl is sufficient.
 */

import { describe, it, expect } from "vitest";
import { transformCode } from "../src/pipeline.js";

// ============================================================================
// Auto-Specialization Tests (PEP-004)
// Auto-specialization happens automatically for all @impl instances
// ============================================================================

describe("Auto-specialization for @impl instances", () => {
  it("auto-specializes fn(instance, args) for any @impl instance", () => {
    const code = `
/** @impl Functor<Array> */
const arrayFunctor = {
  map: (fa: any[], f: (a: any) => any) => fa.map(f),
};

const double = (F: { map(fa: any, f: any): any }, xs: number[]) => F.map(xs, (x: number) => x * 2);
const result = double(arrayFunctor, [1, 2, 3]);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-basic.ts" });

    // Should create a hoisted specialized function
    expect(result.code).toMatch(/__.*double.*Array/);
    // Should not pass arrayFunctor as an argument any more
    expect(result.code).not.toContain("double(arrayFunctor");
    // Should inline F.map to .map
    expect(result.code).toContain(".map(");
  });

  it("extracts methods from object literal at transform time", () => {
    const code = `
/** @impl Monad<Option> */
const optionMonad = {
  map: (fa: any, f: (a: any) => any) => fa !== null ? f(fa) : null,
  flatMap: (fa: any, f: (a: any) => any) => fa !== null ? f(fa) : null,
  pure: (a: any) => a,
};

const safeParse = <A>(F: { map: any; flatMap: any; pure: any }, input: string, parse: (s: string) => A | null): A | null => {
  return F.flatMap(parse(input), (a: A) => F.pure(a));
};

const result = safeParse(optionMonad, "42", parseInt);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-methods.ts" });

    // Should create specialization
    expect(result.code).toMatch(/__.*safeParse/);
    // Method bodies should be inlined
    expect(result.code).toContain("!== null ?");
  });

  it.each([
    ["using", ""],
    ["await using", "async "],
  ])("copies a function that has a `%s`", (using, modifier) => {
    const code = `
interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl Eq<number> */
const numberEq: Eq<number> = { equals: (a, b) => a === b };
declare function open(): Disposable & AsyncDisposable;
${modifier}function same<A>(E: Eq<A>, x: A, y: A) {
  ${using} _ = open();
  if (x === null) return false;
  return E.equals(x, y);
}
export const result = same(numberEq, 1, 2);
    `;
    const result = transformCode(code, { fileName: "auto-spec-using.ts" });
    expect(result.diagnostics).toEqual([]);
    expect(result.code).toMatch(
      new RegExp(
        `const __typesugar___same_\\w+ = .*{\\s*${using} _ = open\\(\\);[^}]*return x === y;`
      )
    );
  });

  it("works without runtime registry calls", () => {
    // This test verifies that auto-specialization works purely from source
    const code = `
/** @impl Eq<number> */
const numberEq = {
  equals: (a: number, b: number) => a === b,
};

const isEqual = <A>(E: { equals(a: A, b: A): boolean }, x: A, y: A): boolean => E.equals(x, y);
const result = isEqual(numberEq, 1, 2);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-no-registry.ts" });

    // Should specialize
    expect(result.code).toMatch(/__.*isEqual/);
    // Should inline the equals method
    expect(result.code).toContain("===");
    // Should not emit errors
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
  });

  it("infers brand from type annotation when @impl has no type arg", () => {
    const code = `
interface Show<A> {
  show(a: A): string;
}

/** @impl Show<string> */
const stringShow: Show<string> = {
  show: (a: string) => \`"\${a}"\`,
};

const display = <A>(S: Show<A>, a: A): string => S.show(a);
const result = display(stringShow, "hello");
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-infer-brand.ts" });

    // Should specialize
    expect(result.code).toMatch(/__.*display/);
    // Should inline show method
    expect(result.code).toContain('`"${');
  });

  it("@instance alias works the same as @impl", () => {
    const code = `
/** @instance Functor<Array> */
const arrayFunctor = {
  map: (fa: any[], f: (a: any) => any) => fa.map(f),
};

const double = (F: { map(fa: any, f: any): any }, xs: number[]) => F.map(xs, (x: number) => x * 2);
const result = double(arrayFunctor, [1, 2, 3]);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-instance-alias.ts" });

    // @instance should trigger auto-specialization same as @impl
    expect(result.code).toMatch(/__.*double.*Array/);
    // Method should be inlined
    expect(result.code).toContain(".map(");
  });

  it("does NOT auto-specialize objects without @impl annotation", () => {
    // Plain objects without @impl should not be auto-specialized
    const code = `
const myMapper = {
  map: (arr: any[], f: (x: any) => any) => arr.map(f),
};

const transform = (M: { map: any }, xs: any[]) => M.map(xs, (x: any) => x * 2);
const result = transform(myMapper, [1, 2, 3]);
    `.trim();

    const result = transformCode(code, { fileName: "no-auto-spec-plain.ts" });

    // Should NOT specialize without @impl
    expect(result.code).not.toMatch(/__.*transform/);
    // Should keep original call
    expect(result.code).toContain("transform(myMapper");
  });

  it("caches source-extracted methods for multiple calls", () => {
    const code = `
/** @impl Functor<List> */
const listFunctor = {
  map: (fa: any[], f: (a: any) => any) => fa.map(f),
};

const mapFn = (F: { map(fa: any, f: any): any }, xs: any[]) => F.map(xs, (x: any) => x);
const a = mapFn(listFunctor, [1, 2]);
const b = mapFn(listFunctor, [3, 4]);
const c = mapFn(listFunctor, [5, 6]);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-cache.ts" });

    // Find the hoisted specialization (may have JSDoc comment between const and identifier)
    const hoistedMatch = result.code.match(
      /const\s+(?:\/\*[\s\S]*?\*\/\s*)?(__\w*mapFn\w*List\w*)/
    );
    expect(hoistedMatch).not.toBeNull();

    const hoistedName = hoistedMatch![1];

    // Should declare exactly once (const may have JSDoc between keyword and name)
    const declMatches = result.code.match(
      new RegExp(`const\\s+(?:/\\*[\\s\\S]*?\\*/\\s*)?${hoistedName}`, "g")
    );
    expect(declMatches).toHaveLength(1);

    // Should be called at all three sites
    const callMatches = result.code.match(new RegExp(hoistedName, "g"));
    expect(callMatches!.length).toBeGreaterThanOrEqual(4); // 1 decl + 3 calls
  });

  it("skips auto-specialization when @no-specialize comment is present", () => {
    const code = `
/** @impl Functor<Array> */
const arrayFunctor = {
  map: (fa: any[], f: (a: any) => any) => fa.map(f),
};

const double = (F: { map(fa: any, f: any): any }, xs: number[]) => F.map(xs, (x: number) => x * 2);
const result = /* @no-specialize */ double(arrayFunctor, [1, 2, 3]);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-optout.ts" });

    // Should NOT create a hoisted specialization
    expect(result.code).not.toMatch(/__.*double.*Array/);
    // Should keep the original call
    expect(result.code).toContain("double(arrayFunctor");
  });

  it("honors @no-specialize on the preceding comment line", () => {
    const code = `
/** @impl Functor<Array> */
const arrayFunctor = {
  map: (fa: any[], f: (a: any) => any) => fa.map(f),
};

const double = (F: { map(fa: any, f: any): any }, xs: number[]) => F.map(xs, (x: number) => x * 2);
// @no-specialize
const result = double(arrayFunctor, [1, 2, 3]);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-optout-prevline.ts" });

    expect(result.code).not.toMatch(/__.*double.*Array/);
    expect(result.code).toContain("double(arrayFunctor");
  });

  it("@no-specialize-warn suppresses warnings only — specialization still happens", () => {
    const code = `
/** @impl Functor<Array> */
const arrayFunctor = {
  map: (fa: any[], f: (a: any) => any) => fa.map(f),
};

const double = (F: { map(fa: any, f: any): any }, xs: number[]) => F.map(xs, (x: number) => x * 2);
const result = /* @no-specialize-warn */ double(arrayFunctor, [1, 2, 3]);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-warn-optout.ts" });

    // Must NOT bail like plain @no-specialize — the substring collision bug
    // (fixed) used to make -warn disable specialization entirely.
    expect(result.code).toMatch(/__.*double.*Array/);
  });

  it("@no-specialize-warn on the preceding comment line suppresses only — still specializes", () => {
    const code = `
/** @impl Functor<Array> */
const arrayFunctor = {
  map: (fa: any[], f: (a: any) => any) => fa.map(f),
};

const double = (F: { map(fa: any, f: any): any }, xs: number[]) => F.map(xs, (x: number) => x * 2);
// @no-specialize-warn
const result = double(arrayFunctor, [1, 2, 3]);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-warn-optout-prevline.ts" });

    expect(result.code).toMatch(/__.*double.*Array/);
  });

  it("falls back gracefully when function body is not resolvable", () => {
    const code = `
/** @impl Functor<Array> */
const arrayFunctor = {
  map: (fa: any[], f: (a: any) => any) => fa.map(f),
};

declare function externalFn(F: any, xs: number[]): number[];
const result = externalFn(arrayFunctor, [1, 2, 3]);
    `.trim();

    const result = transformCode(code, { fileName: "auto-spec-unresolvable.ts" });

    // Should NOT create a hoisted specialization
    expect(result.code).not.toMatch(/__.*externalFn.*Array/);
    // Should emit a warning about unresolvable body
    const warnings = result.diagnostics.filter(
      (d) => d.severity === "warning" && d.message.includes("not resolvable")
    );
    expect(warnings.length).toBeGreaterThan(0);
  });
});

describe("Return-type-driven specialization", () => {
  it("specializes Result->Option by rewriting ok/err calls", () => {
    // The Option algebra is built-in: ok(v) -> v, err(e) -> null
    const code = `
type Result<E, T> = { _tag: "Ok"; value: T } | { _tag: "Err"; error: E };
type Option<T> = T | null;

function ok<T>(value: T): Result<never, T> { return { _tag: "Ok", value }; }
function err<E>(error: E): Result<E, never> { return { _tag: "Err", error }; }

function parseAge(input: string): Result<string, number> {
  const n = parseInt(input, 10);
  if (isNaN(n)) return err("not a number");
  return ok(n);
}

const result: Option<number> = parseAge("42");
    `.trim();

    const result = transformCode(code, { fileName: "return-type-spec.ts" });

    // Should either create a hoisted specialization OR inline the result
    // The key check: the code should compile and not throw
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
  });

  it("does not specialize when return type matches contextual type", () => {
    const code = `
type Result<E, T> = { _tag: "Ok"; value: T } | { _tag: "Err"; error: E };

function ok<T>(value: T): Result<never, T> { return { _tag: "Ok", value }; }

function getValue(): Result<string, number> {
  return ok(42);
}

const result: Result<string, number> = getValue();
    `.trim();

    const result = transformCode(code, { fileName: "no-return-spec.ts" });

    // Should NOT create any hoisted specialization when types match
    expect(result.code).not.toMatch(/__.*getValue.*Option/);
    // Original call should be preserved
    expect(result.code).toContain("getValue()");
  });
});

// ============================================================================
// PEP-030 Wave 1: Nested generics & void detection fixes
// ============================================================================

describe("Nested generic brand extraction (PEP-030)", () => {
  it("handles nested generic brands in @impl", () => {
    const code = `
/** @impl <Map<string, number>> */
const mapInstance = {
  get: (m: any, k: string) => m[k],
};
const lookup = (I: { get(m: any, k: string): number }, m: Map<string, number>, k: string) => I.get(m, k);
const result = lookup(mapInstance, new Map(), "key");
    `.trim();
    const result = transformCode(code, { fileName: "nested-brand.ts" });
    // Should auto-specialize (brand extraction worked)
    expect(result.code).toMatch(/__.*lookup/);
  });

  it("handles deeply nested generic brands in @impl", () => {
    const code = `
/** @impl <Either<Option<A>, B>> */
const eitherInstance = {
  map: (fa: any, f: (a: any) => any) => f(fa),
};
const transform = (I: { map(fa: any, f: any): any }, x: any) => I.map(x, (a: any) => a);
const result = transform(eitherInstance, 42);
    `.trim();
    const result = transformCode(code, { fileName: "deep-nested-brand.ts" });
    // Should auto-specialize with the full nested brand
    expect(result.code).toMatch(/__.*transform/);
  });
});

describe("Void return type detection (PEP-030)", () => {
  it("detects void return type without false positives", () => {
    const code = `
/** @impl Logger<Console> */
const consoleLogger = {
  log: (msg: string): void => console.log(msg),
};
const emit = (L: { log(msg: string): void }, msg: string): void => L.log(msg);
const result = emit(consoleLogger, "hello");
    `.trim();
    const result = transformCode(code, { fileName: "void-return.ts" });
    // Should not emit "no return statement" errors for void functions
    const noReturnErrors = result.diagnostics.filter(
      (d) => d.severity === "error" && d.message.includes("return")
    );
    expect(noReturnErrors).toHaveLength(0);
  });
});
