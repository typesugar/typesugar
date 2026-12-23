/**
 * The parts of @typesugar/testing that run without the transformer, and the
 * type utilities (this file is type-checked by the package's `typecheck`).
 * The macros are tested by running their output, in tests/macro-execution.test.ts.
 */

import { describe, it, expect } from "vitest";

import {
  __seededRandom,
  assert,
  staticAssert,
  forAll,
  type Equal,
  type Extends,
  type Not,
  type IsNever,
  type IsAny,
  type IsUnknown,
} from "../index.js";

describe("__seededRandom", () => {
  it("returns values in [0, 1), never exactly 1", () => {
    // Pick the seed whose first LCG state is 0xffffffff (the largest 32-bit
    // state): seed = (2^32 - 1 - c) · a⁻¹ mod 2^32.
    const M = 1n << 32n;
    const a = 1664525n;
    const c = 1013904223n;
    let inv = 1n;
    for (let i = 0; i < 5; i++) inv = (inv * (2n - a * inv)) % M; // Newton: a·inv ≡ 1
    const seed = Number(((((M - 1n - c) * ((inv + M) % M)) % M) + M) % M);
    const v = __seededRandom(seed)();
    expect(v).toBeLessThan(1);
    const rng = __seededRandom(12345);
    for (let i = 0; i < 1000; i++) {
      const x = rng();
      expect(x >= 0 && x < 1).toBe(true);
    }
  });
});

// ============================================================================
// Runtime Fallback Tests
// ============================================================================

describe("assert runtime fallback", () => {
  it("should pass when condition is true", () => {
    expect(() => assert(true)).not.toThrow();
    expect(() => assert(1 === 1)).not.toThrow();
  });

  it("should throw when condition is false", () => {
    expect(() => assert(false)).toThrow(/assertion failed/i);
  });

  it("should include custom message", () => {
    expect(() => assert(false, "custom message")).toThrow("custom message");
  });
});

describe("staticAssert runtime fallback", () => {
  it("should be a no-op at runtime (placeholder)", () => {
    // staticAssert is a placeholder — it does nothing at runtime
    expect(() => staticAssert(true)).not.toThrow();
    expect(() => staticAssert(false)).not.toThrow();
  });
});

describe("forAll runtime fallback", () => {
  it("should run the property for the specified number of iterations", () => {
    let count = 0;
    forAll(
      (seed) => seed * 2,
      10,
      (_value) => {
        count++;
      }
    );
    expect(count).toBe(10);
  });

  it("should default to 100 iterations", () => {
    let count = 0;
    forAll(
      (seed) => seed,
      (_value) => {
        count++;
      }
    );
    expect(count).toBe(100);
  });

  it("should report the failing input on property violation", () => {
    expect(() =>
      forAll(
        (seed) => seed,
        (value) => {
          if (value === 5) throw new Error("bad value");
        }
      )
    ).toThrow(/Property failed after 6 tests/);
  });

  it("should include the failing value in the error", () => {
    expect(() =>
      forAll(
        (seed) => ({ n: seed }),
        (value) => {
          if (value.n === 3) throw new Error("nope");
        }
      )
    ).toThrow(/Failing input:.*"n":3/);
  });
});

// ============================================================================
// Type Utility Tests (compile-time, verified via TypeScript's type system)
// ============================================================================

describe("type utilities", () => {
  it("Equal should detect equal types", () => {
    type R1 = Equal<number, number>;
    const _r1: R1 = true;
    expect(_r1).toBe(true);
  });

  it("Equal should detect unequal types", () => {
    type R2 = Equal<number, string>;
    const _r2: R2 = false;
    expect(_r2).toBe(false);
  });

  it("Extends should detect subtype relationships", () => {
    type R3 = Extends<"hello", string>;
    const _r3: R3 = true;
    expect(_r3).toBe(true);
  });

  it("Extends should detect non-subtype relationships", () => {
    type R4 = Extends<string, number>;
    const _r4: R4 = false;
    expect(_r4).toBe(false);
  });

  it("Not should negate boolean types", () => {
    type R5 = Not<true>;
    const _r5: R5 = false;
    expect(_r5).toBe(false);

    type R6 = Not<false>;
    const _r6: R6 = true;
    expect(_r6).toBe(true);
  });

  it("IsNever should detect never", () => {
    type R7 = IsNever<never>;
    const _r7: R7 = true;
    expect(_r7).toBe(true);

    type R8 = IsNever<string>;
    const _r8: R8 = false;
    expect(_r8).toBe(false);
  });

  it("IsAny should detect any", () => {
    type R9 = IsAny<any>;
    const _r9: R9 = true;
    expect(_r9).toBe(true);

    type R10 = IsAny<string>;
    const _r10: R10 = false;
    expect(_r10).toBe(false);
  });

  it("IsUnknown should detect unknown", () => {
    type R11 = IsUnknown<unknown>;
    const _r11: R11 = true;
    expect(_r11).toBe(true);

    type R12 = IsUnknown<string>;
    const _r12: R12 = false;
    expect(_r12).toBe(false);

    // any is not unknown
    type R13 = IsUnknown<any>;
    const _r13: R13 = false;
    expect(_r13).toBe(false);
  });
});
