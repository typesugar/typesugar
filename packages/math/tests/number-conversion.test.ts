/**
 * Rational and BigDecimal to and from `number`: the nearest double in one
 * direction, and a value that converts back to the same double in the other.
 */
import { describe, it, expect } from "vitest";
import {
  bigDecimal,
  bigDecimalToNumber,
  meters,
  numericRational,
  rational,
  rationalFromNumber,
  rationalToNumber,
  unitToRational,
} from "../src/index.js";
import { prng } from "./helpers/reference.js";

/** Any finite double, by random bits; about half are far from 1. */
function randDouble(rand: () => number): number {
  const word = () => Math.floor(rand() * 2 ** 32);
  if (rand() < 0.5) return (word() / 1000) * (rand() < 0.5 ? -1 : 1);
  const x = new Float64Array(new Uint32Array([word(), word()]).buffer)[0];
  return Number.isFinite(x) ? x : 1.5;
}

/** Exact comparison of |p/q - x| with |r/s - x|, for x = num/den. */
function closer(p: bigint, q: bigint, r: bigint, s: bigint, num: bigint, den: bigint): boolean {
  const abs = (v: bigint) => (v < 0n ? -v : v);
  return abs(p * den - num * q) * s < abs(r * den - num * s) * q;
}

describe("Rational from number", () => {
  it("converts back to the same number when the bound allows it", () => {
    const noBound = 2n ** 1100n;
    expect(rationalFromNumber(1e-7, noBound)).toEqual({ num: 1n, den: 10n ** 7n });
    expect(rationalFromNumber(0.1, noBound)).toEqual({ num: 1n, den: 10n });
    expect(rationalFromNumber(1 / 3, noBound)).toEqual({ num: 1n, den: 3n });
    expect(rationalFromNumber(-2.5, noBound)).toEqual({ num: -5n, den: 2n });
    for (const x of [0, 5e-324, Number.MAX_VALUE, 1 + Number.EPSILON, Math.PI]) {
      expect(rationalToNumber(rationalFromNumber(x, noBound))).toBe(x);
    }
    const rand = prng(11);
    for (let i = 0; i < 2000; i++) {
      const x = randDouble(rand);
      const back = rationalToNumber(rationalFromNumber(x, noBound));
      if (back !== x) expect({ x, back }).toEqual({ x, back: x });
    }
  });

  it("rationalFromNumber finds a small number when the bound allows it", () => {
    expect(rationalFromNumber(1e-16, 10n ** 20n)).toEqual({ num: 1n, den: 10n ** 16n });
  });

  it("no fraction within the bound is closer", () => {
    const rand = prng(12);
    for (let i = 0; i < 300; i++) {
      const x = rand() * 50;
      const max = 1 + Math.floor(rand() * 60);
      const got = rationalFromNumber(x, BigInt(max));
      expect(got.den <= BigInt(max)).toBe(true);
      const den = 2n ** 60n;
      const num = BigInt(x * 2 ** 60);
      for (let q = 1; q <= max; q++) {
        const p = BigInt(Math.round(x * q));
        if (closer(p, BigInt(q), got.num, got.den, num, den))
          expect({ x, max, got }).toEqual({ x, max, better: `${p}/${q}` });
      }
    }
  });

  it("gives the closest fraction with the default bound", () => {
    // Python: Fraction(x).limit_denominator(1_000_000)
    expect(rationalFromNumber(13057.182715312)).toEqual({ num: 11761270388n, den: 900751n });
    expect(rationalFromNumber(55931.43307005581)).toEqual({ num: 53804696259n, den: 961976n });
    expect(rationalFromNumber(9137.472671197904)).toEqual({ num: 6657306739n, den: 728572n });
  });

  it("drops float noise that the default bound excludes", () => {
    expect(rationalFromNumber(0.1 + 0.2)).toEqual({ num: 3n, den: 10n });
  });

  it("rejects a denominator bound below 1, unless the number is an integer", () => {
    expect(() => rationalFromNumber(0.5, 0n)).toThrow("maxDenominator");
    expect(rationalFromNumber(5, 0n)).toEqual({ num: 5n, den: 1n });
  });
});

describe("Rational to number", () => {
  it("handles parts beyond the range of a double", () => {
    expect(rationalToNumber(rational(10n ** 400n + 1n, 10n ** 400n))).toBe(1);
    expect(rationalToNumber(rational(-(10n ** 400n), 3n * 10n ** 399n))).toBe(-10 / 3);
    expect(rationalToNumber(rational(10n ** 400n, 1n))).toBe(Infinity);
    expect(rationalToNumber(rational(1n, 10n ** 400n))).toBe(0);
  });

  it("rounds once when the result is subnormal", () => {
    expect(rationalToNumber(rational(1n, 8n * 10n ** 307n))).toBe(1.25e-308);
    expect(rationalToNumber(rational(3n, 14n * 10n ** 307n))).toBe(2.1428571428571427e-308);
    expect(rationalToNumber(rational(-24n, 10n ** 310n))).toBe(-2.4e-309);
    expect(rationalToNumber(rational(1n, 2n ** 1075n))).toBe(0); // tie, to even
    expect(rationalToNumber(rational(3n, 2n ** 1075n))).toBe(1e-323); // tie, to even
    expect(rationalToNumber(rational(2n ** 53n - 1n, 2n ** 1075n))).toBe(2 ** -1022);
    const rand = prng(14);
    for (let i = 0; i < 2000; i++) {
      const digits = String(1 + Math.floor(rand() * 1e15));
      const places = 310 + Math.floor(rand() * 28);
      const got = rationalToNumber(rational(BigInt(digits), 10n ** BigInt(places)));
      const want = Number(`${digits}e-${places}`);
      if (got !== want) expect({ digits, places, got }).toEqual({ digits, places, got: want });
    }
  });

  it("rounds a tie with a non-zero remainder away from the tie", () => {
    const half = 2n ** 54n + 2n; // halfway between two doubles
    expect(rationalToNumber(rational(half * 10n ** 30n + 1n, 10n ** 30n))).toBe(2 ** 54 + 4);
    expect(rationalToNumber(rational(half * 10n ** 30n - 1n, 10n ** 30n))).toBe(2 ** 54);
  });
});

describe("BigDecimal to number", () => {
  it("converts back to the same number", () => {
    for (const x of [0.026352211086942662, 5e-324, Number.MAX_VALUE, -0.1]) {
      expect(bigDecimalToNumber(bigDecimal(x))).toBe(x);
    }
    const rand = prng(13);
    for (let i = 0; i < 2000; i++) {
      const x = randDouble(rand);
      const back = bigDecimalToNumber(bigDecimal(x));
      if (back !== x) expect({ x, back }).toEqual({ x, back: x });
    }
  });

  it("handles more digits than a double can hold", () => {
    expect(bigDecimalToNumber(bigDecimal("1." + "0".repeat(399) + "1"))).toBe(1);
  });
});

describe("numericRational.fromNumber and unitToRational", () => {
  it("convert back to the same number", () => {
    expect(numericRational.fromNumber(1e-7)).toEqual({ num: 1n, den: 10n ** 7n });
    expect(unitToRational(meters(1e-7))).toEqual({ num: 1n, den: 10n ** 7n });
    expect(unitToRational(meters(1.5))).toEqual({ num: 3n, den: 2n });
    const rand = prng(15);
    for (let i = 0; i < 500; i++) {
      const x = randDouble(rand);
      const back = rationalToNumber(numericRational.fromNumber(x));
      if (back !== x) expect({ x, back }).toEqual({ x, back: x });
    }
  });
});
