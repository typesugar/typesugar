/**
 * Package-level tests for @typesugar/contracts-refined
 *
 * The package re-exports the widening helpers and length-indexed vectors of
 * @typesugar/type-system and tracks return refinements of functions. The
 * refinement facts themselves (predicates, widening, decidability) are tags
 * on the refined types' declarations, read by the prover per program; they
 * are tested in packages/contracts/tests/refinement-facts.test.ts.
 */
import { describe, it, expect } from "vitest";
import * as contractsRefined from "../src/index.js";
import {
  // Re-exported from type-system
  widen,
  widenTo,
  VEC_PREDICATE_PATTERN,
  extractVecLength,
  generateVecPredicate,
  VecConstructors,
  isVec,
  // Cross-function refinement propagation
  propagateRefinement,
  getRefinementFromCall,
  hasRefinementFromCall,
  getAllPropagatedRefinements,
  clearRefinementPropagation,
} from "../src/index.js";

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

  it("has no brand-keyed registration or lookup API", () => {
    const exportsByName = contractsRefined as Record<string, unknown>;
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

// ============================================================================
// 3. Cross-Function Refinement Propagation
// ============================================================================

// Plain functions: entries are keyed by the function value, not its name.
function abs(): number {
  return 1;
}
function clearTest(): number {
  return 1;
}
function fnA(): number {
  return 1;
}
function fnB(): number {
  return 1;
}
function fnC(): number {
  return 1;
}
function getAllTest(): number {
  return 1;
}
function hasTest(): number {
  return 1;
}
function myFn(): number {
  return 1;
}
function neverExisted(): number {
  return 1;
}
function neverRegistered(): number {
  return 1;
}
function unknownFunction(): number {
  return 1;
}

describe("cross-function refinement propagation", () => {
  describe("propagateRefinement / getRefinementFromCall", () => {
    it("registers and retrieves a function's return refinement", () => {
      propagateRefinement(abs, "Positive");
      expect(getRefinementFromCall(abs)).toBe("Positive");
    });

    it("returns undefined for unregistered functions", () => {
      expect(getRefinementFromCall(unknownFunction)).toBeUndefined();
    });

    it("overwrites previous registration", () => {
      propagateRefinement(myFn, "Positive");
      propagateRefinement(myFn, "NonNegative");
      expect(getRefinementFromCall(myFn)).toBe("NonNegative");
    });

    it("supports multiple different functions", () => {
      propagateRefinement(fnA, "Positive");
      propagateRefinement(fnB, "Byte");
      propagateRefinement(fnC, "NonEmpty");
      expect(getRefinementFromCall(fnA)).toBe("Positive");
      expect(getRefinementFromCall(fnB)).toBe("Byte");
      expect(getRefinementFromCall(fnC)).toBe("NonEmpty");
    });
  });

  describe("hasRefinementFromCall", () => {
    it("returns true for registered functions", () => {
      propagateRefinement(hasTest, "Positive");
      expect(hasRefinementFromCall(hasTest)).toBe(true);
    });

    it("returns false for unregistered functions", () => {
      expect(hasRefinementFromCall(neverRegistered)).toBe(false);
    });
  });

  describe("getAllPropagatedRefinements", () => {
    it("returns an array of [function, brand] pairs", () => {
      propagateRefinement(getAllTest, "Int");
      const all = getAllPropagatedRefinements();
      expect(Array.isArray(all)).toBe(true);
      const entry = all.find(([fn]) => fn === getAllTest);
      expect(entry).toBeDefined();
      expect(entry![1]).toBe("Int");
    });
  });

  describe("clearRefinementPropagation", () => {
    it("removes a function's refinement", () => {
      propagateRefinement(clearTest, "Positive");
      expect(hasRefinementFromCall(clearTest)).toBe(true);
      const removed = clearRefinementPropagation(clearTest);
      expect(removed).toBe(true);
      expect(hasRefinementFromCall(clearTest)).toBe(false);
    });

    it("returns false when clearing a non-existent entry", () => {
      expect(clearRefinementPropagation(neverExisted)).toBe(false);
    });
  });

  describe("keyed by function identity, not name", () => {
    it("keeps same-named functions from different modules apart", () => {
      // Two modules that each export an abs: same name, different functions.
      const moduleA = { abs: (x: number) => Math.abs(x) + 1 };
      const moduleB = { abs: (x: number) => Math.abs(x) };
      Object.defineProperty(moduleA.abs, "name", { value: "abs" });
      Object.defineProperty(moduleB.abs, "name", { value: "abs" });
      propagateRefinement(moduleA.abs, "Positive");
      propagateRefinement(moduleB.abs, "NonNegative");
      expect(getRefinementFromCall(moduleA.abs)).toBe("Positive");
      expect(getRefinementFromCall(moduleB.abs)).toBe("NonNegative");
      expect(moduleA.abs(-2)).toBe(3);
    });

    it("finds a function through an alias (a renamed import binds the same value)", () => {
      const { abs: absoluteValue } = { abs: (x: number) => Math.abs(x) };
      const alias = absoluteValue;
      propagateRefinement(absoluteValue, "NonNegative");
      expect(getRefinementFromCall(alias)).toBe("NonNegative");
    });

    it("does not depend on registration order", () => {
      const caller = () => 1;
      const callee = () => 2;
      propagateRefinement(callee, "Positive");
      propagateRefinement(caller, "Byte");
      const first = [getRefinementFromCall(caller), getRefinementFromCall(callee)];
      clearRefinementPropagation(caller);
      clearRefinementPropagation(callee);
      propagateRefinement(caller, "Byte");
      propagateRefinement(callee, "Positive");
      expect([getRefinementFromCall(caller), getRefinementFromCall(callee)]).toEqual(first);
    });
  });
});
