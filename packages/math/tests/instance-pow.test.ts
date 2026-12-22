/** `pow` in the Numeric instances, and polynomials with object coefficients. */
import { describe, it, expect } from "vitest";
import {
  bigDecimal,
  complex,
  constant,
  contains,
  degree,
  empty,
  floatingComplex,
  fractionalRational,
  divPoly,
  integralMod,
  interval,
  intervalPoint,
  intervalPow,
  isIntervalEmpty,
  mod,
  monomial,
  numericBigDecimal,
  numericComplex,
  numericInterval,
  numericPolynomial,
  numericRational,
  polyEquals,
  polynomial,
  polyToString,
  rational,
  rationalRoots,
  rationalToString,
  complexToString,
} from "../src/index.js";
import { numericNumber } from "@typesugar/std";

const Q = numericRational;

describe("pow", () => {
  it("interval: contains every result, or throws", () => {
    const pow = numericInterval.pow;
    expect(contains(pow(intervalPoint(4), intervalPoint(0.5)), 2)).toBe(true);
    expect(pow(interval(-1, 2), intervalPoint(2))).toEqual({ lo: 0, hi: 4 });
    expect(pow(intervalPoint(2), intervalPoint(-1))).toEqual({ lo: 0.5, hi: 0.5 });
    expect(() => pow(intervalPoint(2), interval(0, 10))).toThrow("single point");
    expect(isIntervalEmpty(pow(intervalPoint(2), empty))).toBe(true);
    expect(pow(empty, intervalPoint(2))).toEqual(empty);
  });

  it("intervalPow: a fractional power drops the negative part, as sqrt does", () => {
    const r = intervalPow(interval(-1, 4), 0.5);
    expect(r.lo).toBe(0);
    expect(contains(r, 2)).toBe(true);
    expect(isIntervalEmpty(intervalPow(interval(-4, -1), 0.5))).toBe(true);
  });

  it("polynomial: only a constant non-negative integer exponent", () => {
    const P = numericPolynomial(numericNumber);
    const p = polynomial([1, 1]);
    expect(P.pow(p, polynomial([2])).coeffs).toEqual([1, 2, 1]);
    expect(P.pow(p, polynomial<number>([])).coeffs).toEqual([1]);
    for (const e of [[-2], [0.5], [1, 1]]) {
      expect(() => P.pow(p, polynomial(e)), String(e)).toThrow(RangeError);
    }
  });

  it("complex: the Numeric and Floating instances agree at zero", () => {
    expect(numericComplex.pow(complex(0), complex(0))).toEqual({ re: 1, im: 0 });
    expect(() => numericComplex.pow(complex(0), complex(-1))).toThrow(RangeError);
    const [a, b] = [complex(1, 2), complex(0.5, -1)];
    expect(numericComplex.pow(a, b)).toEqual(floatingComplex.pow(a, b));
  });
});

describe("integralMod", () => {
  it("needs a prime modulus, and rejects a zero divisor in every method", () => {
    expect(() => integralMod(6)).toThrow("prime");
    const I = integralMod(7);
    const [a, z] = [mod(5, 7), mod(0, 7)];
    for (const f of [I.div, I.mod, I.quot, I.rem, I.divMod]) expect(() => f(a, z)).toThrow();
    expect(I.divMod(a, mod(3, 7))).toEqual([mod(4, 7), mod(0, 7)]);
  });
});

describe("polynomials with object coefficients", () => {
  it("a zero constant or monomial is the zero polynomial", () => {
    expect(degree(constant(rational(0n), Q))).toBe(-1);
    expect(degree(monomial(rational(0n), 3, Q))).toBe(-1);
    const P = numericPolynomial(Q);
    expect(P.fromNumber(0)).toEqual(P.zero());
    expect(() => monomial(1, -1, numericNumber)).toThrow(RangeError);
  });

  it("recognises every form of a BigDecimal zero", () => {
    expect(degree(polynomial([bigDecimal("1"), bigDecimal("0.00")], numericBigDecimal))).toBe(0);
  });

  it("equals compares objects exactly", () => {
    const tiny = (n: bigint) => polynomial([rational(n, 10n ** 11n)]);
    expect(polyEquals(tiny(1n), tiny(2n), Q)).toBe(false);
    expect(polyEquals(tiny(1n), tiny(1n), Q)).toBe(true);
    expect(polyEquals(polynomial([complex(0, 1)]), polynomial([complex(1)]), numericComplex)).toBe(
      false
    );
    expect(polyEquals(polynomial([0.1 + 0.2]), polynomial([0.3]), numericNumber)).toBe(true);
  });

  it("a polynomial equals itself, also over intervals and with infinite coefficients", () => {
    const p = polynomial([interval(1, 2)], numericInterval);
    expect(polyEquals(p, p, numericInterval)).toBe(true);
    const inf = polynomial([Infinity, 1]);
    expect(polyEquals(inf, inf, numericNumber)).toBe(true);
    const [one, longer] = [bigDecimal("1.0"), bigDecimal("1.00")];
    expect(polyEquals(polynomial([one]), polynomial([longer]), numericBigDecimal)).toBe(true);
  });

  it("toString prints every coefficient in full", () => {
    const show = (c: number[]) => polyToString(polynomial(c), numericNumber);
    expect(show([1, 2, 3])).toBe("3x^2 + 2x + 1");
    expect(show([-1, 0, -1, 1])).toBe("x^3 - x^2 - 1");
    expect(show([0, 0.00001])).toBe("0.00001x");
    expect(show([])).toBe("0");
    const third = polynomial([rational(-1n), rational(1n, 3n)]);
    expect(polyToString(third, Q, rationalToString)).toBe("(1/3)x - 1");
    const z = polynomial([complex(0, 1), complex(1)]);
    expect(polyToString(z, numericComplex, complexToString)).toBe("x + (1i)");
  });

  it("division still satisfies a = b·q + r", () => {
    const P = numericPolynomial(Q);
    const a = polynomial([rational(1n), rational(2n), rational(3n)]);
    const b = polynomial([rational(1n), rational(2n)]);
    const [q, r] = divPoly(a, b, Q, fractionalRational);
    expect(polyEquals(P.add(P.mul(b, q), r), a, Q)).toBe(true);
  });
});

describe("rationalRoots", () => {
  it("finds roots that floating point misses", () => {
    expect(rationalRoots(polynomial([-6384, 37196, -35272, 3360]))).toEqual([3 / 14, 0.95, 28 / 3]);
  });

  it("returns distinct roots in ascending order", () => {
    expect(rationalRoots(polynomial([0, 1, 1]))).toEqual([-1, 0]);
    expect(rationalRoots(polynomial([0, 0, 1]))).toEqual([0]);
    expect(rationalRoots(polynomial([1, -2, 1]))).toEqual([1]);
    expect(rationalRoots(polynomial([5]))).toEqual([]);
  });

  it("finds roots among many candidates", () => {
    // (720720x - 1)(x - 720720)
    const roots = rationalRoots(polynomial([720720, -(720720 ** 2) - 1, 720720]));
    expect(roots).toEqual([1 / 720720, 720720]);
  });

  it("rejects coefficients that are not integers", () => {
    expect(() => rationalRoots(polynomial([-0.4, 1]))).toThrow("safe integers");
  });
});
