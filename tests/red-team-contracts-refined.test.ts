/**
 * Red Team Tests for refined types (@typesugar/contracts/refined)
 *
 * Attack surfaces:
 * - Boundary conditions for numeric refinements (Byte, Port, Percentage)
 * - Vec<N> brand helpers
 * - Special numeric values (NaN, Infinity, -0)
 *
 * Widening and decidability are facts on the refined types' declarations,
 * read by the prover: see packages/contracts/tests/refinement-facts.test.ts.
 */
import { describe, it, expect } from "vitest";
import {
  extractVecLength,
  generateVecPredicate,
  VEC_PREDICATE_PATTERN,
} from "@typesugar/contracts/refined";
import {
  Positive,
  NonNegative,
  NonZero,
  Negative,
  Byte,
  Port,
  Percentage,
  Int,
  Finite,
  NonEmpty,
  Trimmed,
} from "@typesugar/type-system";

describe("Contracts-Refined Edge Cases", () => {
  // ==========================================================================
  // Attack 1: Boundary Conditions for Numeric Refinements
  // ==========================================================================
  describe("Numeric boundary conditions", () => {
    describe("Byte refinement (0-255)", () => {
      it("accepts exactly 0 (lower boundary)", () => {
        const result = Byte.safe(0);
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.value).toBe(0);
      });

      it("accepts exactly 255 (upper boundary)", () => {
        const result = Byte.safe(255);
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.value).toBe(255);
      });

      it("rejects -1 (one below lower boundary)", () => {
        const result = Byte.safe(-1);
        expect(result.ok).toBe(false);
      });

      it("rejects 256 (one above upper boundary)", () => {
        const result = Byte.safe(256);
        expect(result.ok).toBe(false);
      });

      it("rejects non-integer within range", () => {
        const result = Byte.safe(127.5);
        expect(result.ok).toBe(false);
      });
    });

    describe("Port refinement (1-65535)", () => {
      it("accepts exactly 1 (lower boundary)", () => {
        const result = Port.safe(1);
        expect(result.ok).toBe(true);
      });

      it("accepts exactly 65535 (upper boundary)", () => {
        const result = Port.safe(65535);
        expect(result.ok).toBe(true);
      });

      it("rejects 0 (one below lower boundary)", () => {
        const result = Port.safe(0);
        expect(result.ok).toBe(false);
      });

      it("rejects 65536 (one above upper boundary)", () => {
        const result = Port.safe(65536);
        expect(result.ok).toBe(false);
      });
    });

    describe("Percentage refinement (0-100)", () => {
      it("accepts exactly 0 (lower boundary)", () => {
        const result = Percentage.safe(0);
        expect(result.ok).toBe(true);
      });

      it("accepts exactly 100 (upper boundary)", () => {
        const result = Percentage.safe(100);
        expect(result.ok).toBe(true);
      });

      it("rejects -0.0001 (just below lower boundary)", () => {
        const result = Percentage.safe(-0.0001);
        expect(result.ok).toBe(false);
      });

      it("rejects 100.0001 (just above upper boundary)", () => {
        const result = Percentage.safe(100.0001);
        expect(result.ok).toBe(false);
      });

      it("accepts non-integer within range (50.5)", () => {
        const result = Percentage.safe(50.5);
        expect(result.ok).toBe(true);
      });
    });
  });

  // ==========================================================================
  // Attack 2: Special Numeric Values (NaN, Infinity, -0)
  // ==========================================================================
  describe("Special numeric values", () => {
    describe("NaN handling", () => {
      it("Positive rejects NaN", () => {
        expect(Positive.is(NaN)).toBe(false);
      });

      it("NonNegative rejects NaN", () => {
        expect(NonNegative.is(NaN)).toBe(false);
      });

      it("Negative rejects NaN", () => {
        expect(Negative.is(NaN)).toBe(false);
      });

      it("NonZero rejects NaN (predicate explicitly excludes NaN)", () => {
        // NonZero predicate is (n) => n !== 0 && !Number.isNaN(n)
        // Correctly rejects NaN since dividing by NaN produces NaN
        const result = NonZero.is(NaN);
        expect(result).toBe(false);
      });

      it("Int rejects NaN", () => {
        expect(Int.is(NaN)).toBe(false);
      });

      it("Finite rejects NaN", () => {
        expect(Finite.is(NaN)).toBe(false);
      });
    });

    describe("Infinity handling", () => {
      it("Positive rejects positive Infinity (finite-only)", () => {
        // Positive is defined as "$ > 0 && Number.isFinite($)" - excludes Infinity
        // Use NonZero if you need to accept Infinity
        expect(Positive.is(Infinity)).toBe(false);
      });

      it("Negative rejects negative Infinity (finite-only)", () => {
        // Negative is defined as "$ < 0 && Number.isFinite($)" - excludes -Infinity
        expect(Negative.is(-Infinity)).toBe(false);
      });

      it("NonNegative rejects positive Infinity (finite-only)", () => {
        // NonNegative is defined as "$ >= 0 && Number.isFinite($)" - excludes Infinity
        expect(NonNegative.is(Infinity)).toBe(false);
      });

      it("Finite rejects positive Infinity", () => {
        expect(Finite.is(Infinity)).toBe(false);
      });

      it("Finite rejects negative Infinity", () => {
        expect(Finite.is(-Infinity)).toBe(false);
      });

      it("Int rejects Infinity", () => {
        expect(Int.is(Infinity)).toBe(false);
      });

      it("Byte rejects Infinity (not in range)", () => {
        expect(Byte.is(Infinity)).toBe(false);
      });
    });

    describe("Negative zero handling", () => {
      it("NonNegative accepts -0", () => {
        // -0 >= 0 is true in JS
        expect(NonNegative.is(-0)).toBe(true);
      });

      it("Positive rejects -0", () => {
        // -0 > 0 is false
        expect(Positive.is(-0)).toBe(false);
      });

      it("Negative rejects -0", () => {
        // -0 < 0 is false
        expect(Negative.is(-0)).toBe(false);
      });

      it("NonZero rejects -0", () => {
        // -0 !== 0 is false in JS
        expect(NonZero.is(-0)).toBe(false);
      });

      it("Byte accepts -0 (treated as 0)", () => {
        // -0 is treated as 0 in numeric comparisons
        expect(Byte.is(-0)).toBe(true);
      });
    });
  });

  // ==========================================================================
  // Attack 3: Vec<N> brand helpers
  // ==========================================================================
  describe("Vec<N> brand helpers", () => {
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
        const pred = generateVecPredicate("Vec<5>");
        expect(pred).toBe("$.length === 5");
      });

      it("generates predicate for Vec<0>", () => {
        const pred = generateVecPredicate("Vec<0>");
        expect(pred).toBe("$.length === 0");
      });

      it("returns undefined for non-Vec types", () => {
        expect(generateVecPredicate("Array")).toBeUndefined();
        expect(generateVecPredicate("Byte")).toBeUndefined();
      });
    });

    describe("VEC_PREDICATE_PATTERN", () => {
      it("pattern matches Vec<N> format", () => {
        expect(VEC_PREDICATE_PATTERN.test("Vec<5>")).toBe(true);
        expect(VEC_PREDICATE_PATTERN.test("Vec<0>")).toBe(true);
        expect(VEC_PREDICATE_PATTERN.test("Vec<123>")).toBe(true);
      });

      it("pattern rejects invalid formats", () => {
        expect(VEC_PREDICATE_PATTERN.test("Vec")).toBe(false);
        expect(VEC_PREDICATE_PATTERN.test("Vec<>")).toBe(false);
        expect(VEC_PREDICATE_PATTERN.test("Vec<abc>")).toBe(false);
        expect(VEC_PREDICATE_PATTERN.test("Array<5>")).toBe(false);
      });
    });
  });

  // ==========================================================================
  // Attack 4: String Refinement Edge Cases
  // ==========================================================================
  describe("String refinement edge cases", () => {
    describe("NonEmpty edge cases", () => {
      it("rejects empty string", () => {
        expect(NonEmpty.is("")).toBe(false);
      });

      it("accepts single character", () => {
        expect(NonEmpty.is("a")).toBe(true);
      });

      it("accepts whitespace-only string", () => {
        expect(NonEmpty.is("   ")).toBe(true);
      });

      it("accepts string with null character", () => {
        expect(NonEmpty.is("\0")).toBe(true);
      });
    });

    describe("Trimmed edge cases", () => {
      it("accepts string with no whitespace", () => {
        expect(Trimmed.is("hello")).toBe(true);
      });

      it("accepts empty string (trim of empty is empty)", () => {
        expect(Trimmed.is("")).toBe(true);
      });

      it("rejects leading whitespace", () => {
        expect(Trimmed.is(" hello")).toBe(false);
      });

      it("rejects trailing whitespace", () => {
        expect(Trimmed.is("hello ")).toBe(false);
      });

      it("accepts internal whitespace", () => {
        expect(Trimmed.is("hello world")).toBe(true);
      });

      it("rejects tab characters at edges", () => {
        expect(Trimmed.is("\thello")).toBe(false);
        expect(Trimmed.is("hello\t")).toBe(false);
      });

      it("rejects newline at edges", () => {
        expect(Trimmed.is("\nhello")).toBe(false);
        expect(Trimmed.is("hello\n")).toBe(false);
      });
    });
  });
});
