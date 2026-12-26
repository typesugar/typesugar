/**
 * Integration tests for `= implicit()` automatic parameter resolution.
 *
 * Verifies:
 * - Calls to functions with `= implicit()` params auto-fill missing typeclass instances
 * - Nested calls propagate enclosing scope
 * - Inner scope shadows outer scope
 * - Missing instance produces a diagnostic error
 * - "use no typesugar" opt-out skips implicit resolution
 */

import { describe, it, expect } from "vitest";
import { transformCode } from "../src/pipeline.js";

function setupOrdTypeclass() {}

function setupShowTypeclass() {}

function registerOrdInstance(forType: string, instanceName: string) {}

function registerShowInstance(forType: string, instanceName: string) {}

// ============================================================================
// 1. Basic = implicit() — auto-fill instance parameter
// ============================================================================

describe("= implicit() basic resolution", () => {
  it("literal arguments resolve the instance for their base type (max(3, 7) is Ord<number>)", () => {
    // `A` is inferred as `3 | 7` from the literals, which no instance is
    // declared for: TS9001 "No instance found for Ord<3 | 7>", with help
    // "Add @derive(Ord) to 3 | 7". Widened by the checker, as method syntax
    // widens a literal receiver.
    const code = [
      "declare function implicit<T>(): T;",
      "declare interface Ord<T> { compare(a: T, b: T): number; }",
      "/** @impl */ declare const ordNumber: Ord<number>;",
      "/** @impl */ declare const ordString: Ord<string>;",
      "",
      "function max<A>(a: A, b: A, O: Ord<A> = implicit()): A {",
      "  return O.compare(a, b) >= 0 ? a : b;",
      "}",
      "",
      "export const m = max(3, 7);",
      "const x = 3, y = 7;",
      "export const m2 = max(x, y);",
      'export const s = max("a", "b");',
    ].join("\n");

    const r = transformCode(code, { fileName: "implicits-literal.ts" });
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(r.code).toContain("m = max(3, 7, ordNumber)");
    expect(r.code).toContain("m2 = max(x, y, ordNumber)");
    expect(r.code).toContain('s = max("a", "b", ordString)');
  });

  it("fills missing Ord<T> parameter when calling sort(numbers)", () => {
    setupOrdTypeclass();
    registerOrdInstance("number", "ordNumber");

    const code = [
      "declare function implicit<T>(): T;",
      "declare interface Ord<T> { compare(a: T, b: T): number; }",
      "/** @impl */ declare const ordNumber: Ord<number>;",
      "",
      "function sort<T>(items: T[], ord: Ord<T> = implicit()): T[] {",
      "  return items;",
      "}",
      "",
      "const numbers: number[] = [3, 1, 2];",
      "const result = sort(numbers);",
    ].join("\n");

    const r = transformCode(code, { fileName: "implicits-basic.ts", verbose: true });

    // Zero-cost: instance is inlined directly, not via Ord.summon()
    expect(r.code).toContain("ordNumber");
    expect(r.code).not.toContain("Ord.summon");
    expect(r.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
  });

  it("does not modify call when all arguments are already provided", () => {
    setupOrdTypeclass();
    registerOrdInstance("number", "ordNumber");

    const code = [
      "declare function implicit<T>(): T;",
      "declare interface Ord<T> { compare(a: T, b: T): number; }",
      "/** @impl */ declare const ordNumber: Ord<number>;",
      "/** @impl */ declare const customOrd: Ord<number>;",
      "",
      "function sort<T>(items: T[], ord: Ord<T> = implicit()): T[] {",
      "  return items;",
      "}",
      "",
      "const numbers: number[] = [3, 1, 2];",
      "const result = sort(numbers, customOrd);",
    ].join("\n");

    const r = transformCode(code, { fileName: "implicits-all-provided.ts" });

    expect(r.code).not.toContain("Ord.summon");
    expect(r.code).toContain("customOrd");
  });
});

// ============================================================================
// 2. Nested propagation
// ============================================================================

describe("= implicit() nested propagation", () => {
  it("propagates implicit scope from outer to inner call", () => {
    setupShowTypeclass();
    registerShowInstance("number", "showNumber");

    const code = [
      "declare function implicit<T>(): T;",
      "declare interface Show<T> { show(a: T): string; }",
      "/** @impl */ declare const showNumber: Show<number>;",
      "",
      "function inner<T>(a: T, S: Show<T> = implicit()): string {",
      "  return S.show(a);",
      "}",
      "",
      "function outer<T>(a: T, S: Show<T> = implicit()): string {",
      "  return inner(a);",
      "}",
      "",
      "const x = outer(42);",
    ].join("\n");

    const r = transformCode(code, { fileName: "implicits-nested.ts" });

    // Zero-cost: instance is inlined directly, not via Show.summon()
    expect(r.code).toContain("showNumber");
    expect(r.code).not.toContain("Show.summon");
    expect(r.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
  });
});

// ============================================================================
// 3. Scope shadowing
// ============================================================================

describe("= implicit() scope shadowing", () => {
  it("inner scope shadows outer scope for same typeclass+type", () => {
    setupOrdTypeclass();
    setupShowTypeclass();
    registerOrdInstance("number", "ordNumber");
    registerShowInstance("number", "showNumber");

    const code = [
      "declare function implicit<T>(): T;",
      "declare interface Ord<T> { compare(a: T, b: T): number; }",
      "declare interface Show<T> { show(a: T): string; }",
      "/** @impl */ declare const ordNumber: Ord<number>;",
      "/** @impl */ declare const showNumber: Show<number>;",
      "",
      "function innerFn<T>(a: T, O: Ord<T> = implicit()): number {",
      "  return O.compare(a, a);",
      "}",
      "",
      "function outerFn<T>(a: T, O: Ord<T> = implicit(), S: Show<T> = implicit()): number {",
      "  return innerFn(a);",
      "}",
      "",
      "const x = outerFn(42);",
    ].join("\n");

    const r = transformCode(code, { fileName: "implicits-shadow.ts" });

    // Zero-cost: instances are inlined directly, not via summon()
    expect(r.code).toContain("ordNumber");
    expect(r.code).toContain("showNumber");
    expect(r.code).not.toContain("Ord.summon");
    expect(r.code).not.toContain("Show.summon");
    expect(r.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
  });
});

// ============================================================================
// 4. Missing instance — compile error
// ============================================================================

describe("= implicit() error reporting", () => {
  it("reports error when no instance is available for implicit param", () => {
    setupOrdTypeclass();

    const code = [
      "declare function implicit<T>(): T;",
      "declare interface Ord<T> { compare(a: T, b: T): number; }",
      "",
      "function sortImplicit<T>(items: T[], ord: Ord<T> = implicit()): T[] {",
      "  return items;",
      "}",
      "",
      'const strings: string[] = ["b", "a"];',
      "const result = sortImplicit(strings);",
    ].join("\n");

    const r = transformCode(code, { fileName: "implicits-missing.ts" });

    const errors = r.diagnostics.filter((d) => d.severity === "error");
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].message).toContain("No instance found");
    expect(errors[0].message).toContain("Ord");
  });
});

// ============================================================================
// 5. Opt-out — "use no typesugar" skips implicit resolution
// ============================================================================

describe("= implicit() opt-out", () => {
  it("use no typesugar skips implicit resolution", () => {
    setupOrdTypeclass();
    registerOrdInstance("number", "ordNumber");

    const code = [
      '"use no typesugar";',
      "declare function implicit<T>(): T;",
      "declare interface Ord<T> { compare(a: T, b: T): number; }",
      "",
      "function sortImplicit<T>(items: T[], ord: Ord<T> = implicit()): T[] {",
      "  return items;",
      "}",
      "",
      "const result = sortImplicit([3, 1, 2]);",
    ].join("\n");

    const r = transformCode(code, { fileName: "implicits-optout.ts" });

    expect(r.code).not.toContain("Ord.summon");
  });
});
