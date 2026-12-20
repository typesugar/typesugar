/**
 * Tests for the @typesugar/contracts/refined subpath (formerly
 * @typesugar/contracts-refined).
 *
 * The subpath re-exports the widening helpers and length-indexed vectors of
 * @typesugar/type-system. The refinement facts themselves (predicates,
 * widening, decidability) are tags on the refined types' declarations, read
 * by the prover per program; they are tested in refinement-facts.test.ts.
 */
import { describe, it, expect } from "vitest";
import * as refined from "../src/refined.js";
import {
  // Re-exported from type-system
  widen,
  widenTo,
  VEC_PREDICATE_PATTERN,
  extractVecLength,
  generateVecPredicate,
  VecConstructors,
  isVec,
} from "../src/refined.js";

// ============================================================================
// 1. Exports
// ============================================================================

describe("exports", () => {
  it("re-exports type-system functions", () => {
    expect(typeof widen).toBe("function");
    expect(typeof widenTo).toBe("function");
    expect(typeof extractVecLength).toBe("function");
    expect(typeof generateVecPredicate).toBe("function");
    expect(typeof isVec).toBe("function");
  });

  it("re-exports VEC_PREDICATE_PATTERN as a RegExp", () => {
    expect(VEC_PREDICATE_PATTERN).toBeInstanceOf(RegExp);
  });

  it("re-exports VecConstructors", () => {
    expect(VecConstructors).toBeDefined();
  });

  it("exports Vec as a value too, the same object as VecConstructors", () => {
    // The .d.ts declares Vec as type and value (rollup-plugin-dts drops a
    // \`type\` modifier on a symbol that is both), so a type-only re-export
    // let \`Vec.empty()\` type-check and then throw at run time.
    expect(typeof refined.Vec).toBe("object");
    expect(refined.Vec).toBe(refined.VecConstructors);
    expect(refined.Vec.empty<number>()).toEqual([]);
  });

  it("has no registration or lookup API", () => {
    const exportsByName = refined as Record<string, unknown>;
    for (const removed of [
      "registerRefinementPredicate",
      "getRefinementPredicate",
      "getRegisteredPredicates",
      "hasRefinementPredicate",
      "registerSubtypingRule",
      "getSubtypingRule",
      "canWiden",
      "getAllSubtypingRules",
      "registerDecidability",
      "getDecidability",
      "registerDynamicPredicateGenerator",
      "isSubtype",
      "getAllSubtypingDeclarations",
      "registerValidationRule",
      "getValidationRule",
      "validateRefined",
      "registerValidationBridge",
      "callSatisfiesRefinement",
      // Return-refinement tracking: a runtime table nothing read
      "propagateRefinement",
      "getRefinementFromCall",
      "hasRefinementFromCall",
      "clearRefinementPropagation",
    ]) {
      expect(exportsByName[removed], removed).toBeUndefined();
    }
  });
});

// ============================================================================
// 2. Vec<N> Dynamic Predicate Generation
// ============================================================================

describe("Vec<N> brand helpers", () => {
  describe("VEC_PREDICATE_PATTERN", () => {
    it("matches Vec<N> format", () => {
      expect(VEC_PREDICATE_PATTERN.test("Vec<5>")).toBe(true);
      expect(VEC_PREDICATE_PATTERN.test("Vec<0>")).toBe(true);
      expect(VEC_PREDICATE_PATTERN.test("Vec<123>")).toBe(true);
    });

    it("rejects invalid formats", () => {
      expect(VEC_PREDICATE_PATTERN.test("Vec")).toBe(false);
      expect(VEC_PREDICATE_PATTERN.test("Vec<>")).toBe(false);
      expect(VEC_PREDICATE_PATTERN.test("Vec<abc>")).toBe(false);
      expect(VEC_PREDICATE_PATTERN.test("Array<5>")).toBe(false);
    });
  });

  describe("extractVecLength", () => {
    it("extracts length from Vec<5>", () => {
      expect(extractVecLength("Vec<5>")).toBe(5);
    });

    it("extracts length from Vec<0>", () => {
      expect(extractVecLength("Vec<0>")).toBe(0);
    });

    it("extracts length from Vec<100>", () => {
      expect(extractVecLength("Vec<100>")).toBe(100);
    });

    it("returns undefined for non-Vec types", () => {
      expect(extractVecLength("Array")).toBeUndefined();
      expect(extractVecLength("Byte")).toBeUndefined();
      expect(extractVecLength("Vec")).toBeUndefined();
    });

    it("returns undefined for malformed Vec types", () => {
      expect(extractVecLength("Vec<>")).toBeUndefined();
      expect(extractVecLength("Vec<abc>")).toBeUndefined();
      expect(extractVecLength("Vec<-1>")).toBeUndefined();
    });
  });

  describe("generateVecPredicate", () => {
    it("generates predicate for Vec<5>", () => {
      expect(generateVecPredicate("Vec<5>")).toBe("$.length === 5");
    });

    it("generates predicate for Vec<0>", () => {
      expect(generateVecPredicate("Vec<0>")).toBe("$.length === 0");
    });

    it("returns undefined for non-Vec types", () => {
      expect(generateVecPredicate("Array")).toBeUndefined();
      expect(generateVecPredicate("Byte")).toBeUndefined();
    });
  });

  describe("isVec runtime check", () => {
    it("returns false for plain arrays (no Vec brand)", () => {
      expect(isVec([1, 2, 3])).toBe(false);
    });

    it("returns false for empty plain array", () => {
      expect(isVec([])).toBe(false);
    });

    it("returns false for non-array values", () => {
      expect(isVec("hello")).toBe(false);
      expect(isVec(42)).toBe(false);
      expect(isVec(null)).toBe(false);
      expect(isVec(undefined)).toBe(false);
    });

    it("returns true for Vec created via VecConstructors", () => {
      const vec = VecConstructors.tuple(1, 2, 3);
      expect(isVec(vec)).toBe(true);
    });
  });
});
