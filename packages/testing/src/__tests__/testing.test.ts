/**
 * The parts of @typesugar/testing that run without the transformer, and the
 * type utilities (this file is type-checked by the package's `typecheck`).
 * The macros are tested by running their output, in tests/macro-execution.test.ts.
 */

import { describe, it, expect, expectTypeOf } from "vitest";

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
  it("returns values in [0, 1)", () => {
    const rng = __seededRandom(12345);
    for (let i = 0; i < 1000; i++) {
      const x = rng();
      expect(x >= 0 && x < 1).toBe(true);
    }
  });

  it("gives consecutive seeds unrelated first values", () => {
    // forAll passes 0, 1, 2, …: ten equal buckets must all be hit in 100 runs.
    const buckets = new Set(
      Array.from({ length: 100 }, (_, seed) => Math.floor(__seededRandom(seed)() * 10))
    );
    expect(buckets.size).toBe(10);
    expect(__seededRandom(0.1)()).not.toBe(__seededRandom(0.2)());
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

  it("fails when the property returns false", () => {
    expect(() =>
      forAll(
        (seed) => seed,
        (n) => n < 5
      )
    ).toThrow(
      "Property failed after 6 tests.\nFailing input: 5\nError: the property returned false"
    );
  });

  it("runs async properties one after another and returns a promise", async () => {
    const log: string[] = [];
    const done = forAll(
      (seed) => seed,
      3,
      async (n) => {
        log.push(`start ${n}`);
        await Promise.resolve();
        log.push(`end ${n}`);
      }
    );
    expectTypeOf(done).toEqualTypeOf<Promise<void>>();
    await done;
    expect(log).toEqual(["start 0", "end 0", "start 1", "end 1", "start 2", "end 2"]);
  });

  it("rejects when an async property rejects, throws or resolves to false", async () => {
    const id = (seed: number) => seed;
    await expect(
      forAll(id, async (n) => {
        if (n === 2) throw new Error("two");
      })
    ).rejects.toThrow("Property failed after 3 tests.\nFailing input: 2\nError: two");
    await expect(forAll(id, async (n) => n < 4)).rejects.toThrow("Property failed after 5 tests");
    await expect(
      forAll(id, (n) => {
        if (n === 1) throw new Error("sync");
        return Promise.resolve();
      })
    ).rejects.toThrow("Property failed after 2 tests.\nFailing input: 1\nError: sync");
  });

  it("returns nothing for a property that returns nothing", () => {
    const result = forAll(
      (seed) => seed,
      (_n) => {}
    );
    expectTypeOf(result).toEqualTypeOf<void>();
    expect(result).toBeUndefined();
    const id = (seed: number) => seed;
    const explicit = forAll<number>(id, 0, () => {});
    expectTypeOf(explicit).toEqualTypeOf<void | Promise<void>>();
    const throws = (): never => {
      throw new Error("no");
    };
    const never = forAll(id, 0, throws);
    expectTypeOf(never).toEqualTypeOf<void>();
    const wrapper = (countOrProperty: number | ((n: number) => void), property?: () => void) =>
      forAll(id, countOrProperty, property);
    expect(() => wrapper(2, throws)).toThrow("Property failed after 1 tests");
  });

  it("prints inputs JSON can't, in full", () => {
    const fail = (value: unknown) => () =>
      forAll(
        () => value,
        () => false
      );
    expect(fail(5n)).toThrow("Failing input: 5n\n");
    expect(fail({ x: NaN, m: new Map([["a", 1]]) })).toThrow(
      'Failing input: {"x":NaN,"m":Map(1) {"a" => 1}}\n'
    );
    expect(fail("x".repeat(500))).toThrow(`Failing input: "${"x".repeat(500)}"\n`);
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
