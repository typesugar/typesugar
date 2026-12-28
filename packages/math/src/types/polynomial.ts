/**
 * Polynomial<F> - Polynomials over any ring
 *
 * Polynomials are represented as arrays of coefficients where
 * coeffs[i] is the coefficient of x^i. The polynomial ring F[x]
 * inherits algebraic structure from the coefficient ring F.
 *
 * @example
 * ```typescript
 * import { numericNumber } from "@typesugar/std";
 *
 * // p(x) = 1 + 2x + 3x²
 * const p = polynomial([1, 2, 3]);
 *
 * // Evaluate at x = 2
 * evaluate(p, 2, numericNumber);  // 1 + 4 + 12 = 17
 *
 * // Arithmetic
 * const q = polynomial([1, 1]);  // 1 + x
 * const sum = addPoly(p, q, numericNumber);  // 2 + 3x + 3x²
 * const prod = mulPoly(p, q, numericNumber); // 1 + 3x + 5x² + 3x³
 * ```
 */

import type { Numeric, Fractional } from "@typesugar/std";

// ============================================================================
// Type Definition
// ============================================================================

/**
 * A polynomial with coefficients of type F.
 * coeffs[i] is the coefficient of x^i.
 * Leading zeros are trimmed.
 */
export interface Polynomial<F> {
  readonly coeffs: readonly F[];
}

// ============================================================================
// Constructors
// ============================================================================

/**
 * Create a polynomial from coefficients.
 * Trims trailing zeros.
 */
export function polynomial<F>(coeffs: F[], N?: Numeric<F>): Polynomial<F> {
  // Trim trailing zeros. Without `N` only number/bigint zeros are recognised;
  // pass the Numeric instance to trim object coefficients (Rational, Complex,
  // …) too — every arithmetic operation below does (MU-6).
  let end = coeffs.length;
  while (end > 0 && (N ? isZeroCoeffWith(coeffs[end - 1], N) : isZeroCoeff(coeffs[end - 1]))) {
    end--;
  }
  return { coeffs: coeffs.slice(0, end) };
}

/**
 * Create a constant polynomial c.
 */
export function constant<F>(c: F, N: Numeric<F>): Polynomial<F> {
  return polynomial([c], N);
}

/**
 * Create a monomial coeff * x^degree.
 */
export function monomial<F>(coeff: F, degree: number, N: Numeric<F>): Polynomial<F> {
  if (!Number.isSafeInteger(degree) || degree < 0) {
    throw new RangeError(`monomial: degree must be a non-negative integer, got ${degree}`);
  }
  const coeffs = new Array<F>(degree + 1).fill(N.zero());
  coeffs[degree] = coeff;
  return polynomial(coeffs, N);
}

/**
 * Create the zero polynomial.
 */
export function zeroPoly<F>(): Polynomial<F> {
  return { coeffs: [] };
}

/**
 * Create the polynomial 1.
 */
export function onePoly<F>(N: Numeric<F>): Polynomial<F> {
  return { coeffs: [N.one()] };
}

/**
 * Create the polynomial x.
 */
export function xPoly<F>(N: Numeric<F>): Polynomial<F> {
  return { coeffs: [N.zero(), N.one()] };
}

// ============================================================================
// Helper Functions
// ============================================================================

function isZeroCoeff(c: unknown): boolean {
  if (typeof c === "number") return c === 0;
  if (typeof c === "bigint") return c === 0n;
  return false;
}

/**
 * N-aware zero test: number/bigint directly, otherwise structural equality
 * with `N.zero()` (e.g. Rational {num: 0n, den: 1n}, Complex {re: 0, im: 0}).
 * Deliberately not `N.toNumber(c) === 0`, which would call a tiny non-zero
 * Rational, or a purely imaginary Complex, zero.
 */
function isZeroCoeffWith<F>(c: F, N: Numeric<F>): boolean {
  if (typeof c === "number") return c === 0;
  if (typeof c === "bigint") return c === 0n;
  // Adding zero normalizes types with several forms of zero (BigDecimal 0.00).
  return structurallyEqual(N.add(c, N.zero()), N.zero());
}

function structurallyEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "number" && typeof b === "number") return a === b; // 0 === -0
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) =>
    structurallyEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
  );
}

// ============================================================================
// Queries
// ============================================================================

/**
 * Get the degree of a polynomial.
 * The zero polynomial has degree -1 by convention.
 */
export function degree<F>(p: Polynomial<F>): number {
  return p.coeffs.length - 1;
}

/**
 * Check if the polynomial is zero.
 */
export function isZero<F>(p: Polynomial<F>): boolean {
  return p.coeffs.length === 0;
}

/**
 * Get the leading coefficient.
 * Returns undefined for the zero polynomial.
 */
export function leading<F>(p: Polynomial<F>): F | undefined {
  if (p.coeffs.length === 0) return undefined;
  return p.coeffs[p.coeffs.length - 1];
}

/**
 * Get the coefficient of x^n.
 */
export function coeff<F>(p: Polynomial<F>, n: number, N: Numeric<F>): F {
  if (n < 0 || n >= p.coeffs.length) return N.zero();
  return p.coeffs[n];
}

// ============================================================================
// Evaluation
// ============================================================================

/**
 * Evaluate the polynomial at a point using Horner's method.
 * This is O(n) and numerically stable.
 */
export function evaluate<F>(p: Polynomial<F>, x: F, N: Numeric<F>): F {
  if (p.coeffs.length === 0) {
    return N.zero();
  }

  // Horner's method: p(x) = c0 + x(c1 + x(c2 + ...))
  let result = p.coeffs[p.coeffs.length - 1];
  for (let i = p.coeffs.length - 2; i >= 0; i--) {
    result = N.add(N.mul(result, x), p.coeffs[i]);
  }
  return result;
}

// ============================================================================
// Arithmetic Operations
// ============================================================================

/**
 * Add two polynomials.
 */
export function addPoly<F>(a: Polynomial<F>, b: Polynomial<F>, N: Numeric<F>): Polynomial<F> {
  const maxLen = Math.max(a.coeffs.length, b.coeffs.length);
  const result: F[] = [];

  for (let i = 0; i < maxLen; i++) {
    const ai = i < a.coeffs.length ? a.coeffs[i] : N.zero();
    const bi = i < b.coeffs.length ? b.coeffs[i] : N.zero();
    result.push(N.add(ai, bi));
  }

  return polynomial(result, N);
}

/**
 * Subtract two polynomials.
 */
export function subPoly<F>(a: Polynomial<F>, b: Polynomial<F>, N: Numeric<F>): Polynomial<F> {
  const maxLen = Math.max(a.coeffs.length, b.coeffs.length);
  const result: F[] = [];

  for (let i = 0; i < maxLen; i++) {
    const ai = i < a.coeffs.length ? a.coeffs[i] : N.zero();
    const bi = i < b.coeffs.length ? b.coeffs[i] : N.zero();
    result.push(N.sub(ai, bi));
  }

  return polynomial(result, N);
}

/**
 * Multiply two polynomials (convolution).
 */
export function mulPoly<F>(a: Polynomial<F>, b: Polynomial<F>, N: Numeric<F>): Polynomial<F> {
  if (a.coeffs.length === 0 || b.coeffs.length === 0) {
    return zeroPoly();
  }

  const resultLen = a.coeffs.length + b.coeffs.length - 1;
  const result: F[] = new Array(resultLen).fill(null).map(() => N.zero());

  for (let i = 0; i < a.coeffs.length; i++) {
    for (let j = 0; j < b.coeffs.length; j++) {
      result[i + j] = N.add(result[i + j], N.mul(a.coeffs[i], b.coeffs[j]));
    }
  }

  return polynomial(result, N);
}

/**
 * Negate a polynomial.
 */
export function negatePoly<F>(p: Polynomial<F>, N: Numeric<F>): Polynomial<F> {
  return { coeffs: p.coeffs.map((c) => N.negate(c)) };
}

/**
 * Multiply a polynomial by a scalar.
 */
export function scalePoly<F>(p: Polynomial<F>, scalar: F, N: Numeric<F>): Polynomial<F> {
  return polynomial(
    p.coeffs.map((c) => N.mul(c, scalar)),
    N
  );
}

// ============================================================================
// Calculus (for Fractional coefficients)
// ============================================================================

/**
 * Compute the derivative of a polynomial.
 */
export function derivative<F>(p: Polynomial<F>, N: Numeric<F>): Polynomial<F> {
  if (p.coeffs.length <= 1) {
    return zeroPoly();
  }

  const result: F[] = [];
  for (let i = 1; i < p.coeffs.length; i++) {
    result.push(N.mul(p.coeffs[i], N.fromNumber(i)));
  }

  return polynomial(result, N);
}

/**
 * Compute the indefinite integral of a polynomial (with constant 0).
 * Requires Fractional for division.
 */
export function integral<F>(p: Polynomial<F>, N: Numeric<F>, F: Fractional<F>): Polynomial<F> {
  if (p.coeffs.length === 0) {
    return zeroPoly();
  }

  const result: F[] = [N.zero()]; // constant of integration
  for (let i = 0; i < p.coeffs.length; i++) {
    result.push(F.div(p.coeffs[i], N.fromNumber(i + 1)));
  }

  return polynomial(result, N);
}

/**
 * Compute the nth derivative.
 */
export function nthDerivative<F>(p: Polynomial<F>, n: number, N: Numeric<F>): Polynomial<F> {
  let result = p;
  for (let i = 0; i < n; i++) {
    result = derivative(result, N);
  }
  return result;
}

// ============================================================================
// Polynomial Division
// ============================================================================

/**
 * Polynomial long division.
 * Returns [quotient, remainder] such that a = b * quotient + remainder.
 * Requires Fractional for coefficient division.
 */
export function divPoly<F>(
  a: Polynomial<F>,
  b: Polynomial<F>,
  N: Numeric<F>,
  Fr: Fractional<F>
): [Polynomial<F>, Polynomial<F>] {
  // Trim with the N-aware zero test: `polynomial(coeffs)` without N leaves
  // trailing object zeros (e.g. Rational 0) in place.
  a = polynomial([...a.coeffs], N);
  b = polynomial([...b.coeffs], N);
  if (isZero(b)) {
    throw new RangeError("Polynomial division by zero");
  }

  if (degree(a) < degree(b)) {
    return [zeroPoly(), a];
  }

  // Long division on a working copy. Each step DROPS the remainder's leading
  // term explicitly instead of relying on `leadR - (leadR/leadB)·leadB`
  // cancelling to an exact, trimmable zero (MU-6): that never happens for
  // object coefficients (Rational looped forever) and often not for floats
  // (the loop then ran on a residue and overwrote quotient terms). The loop
  // is bounded by deg(a) − deg(b) + 1 iterations.
  const leadB = leading(b)!;
  const db = degree(b);
  const r: F[] = [...a.coeffs];
  const quotCoeffs: F[] = new Array(degree(a) - db + 1).fill(N.zero());

  for (let k = r.length - 1; k >= db; k--) {
    const coeff = Fr.div(r[k], leadB);
    quotCoeffs[k - db] = coeff;
    for (let j = 0; j < db; j++) {
      r[k - db + j] = N.sub(r[k - db + j], N.mul(coeff, b.coeffs[j]));
    }
  }

  return [polynomial(quotCoeffs, N), polynomial(r.slice(0, db), N)];
}

/**
 * Compute GCD of two polynomials (Euclidean algorithm).
 * Returns a monic polynomial.
 *
 * Use exact coefficients such as Rational. With `number`, rounding leaves a tiny
 * remainder where the exact one is zero, and the result is then usually 1.
 */
export function gcdPoly<F>(
  a: Polynomial<F>,
  b: Polynomial<F>,
  N: Numeric<F>,
  Fr: Fractional<F>
): Polynomial<F> {
  while (!isZero(b)) {
    const [, r] = divPoly(a, b, N, Fr);
    a = b;
    b = r;
  }

  // Make monic
  const lead = leading(a);
  if (lead === undefined) return zeroPoly();
  return scalePoly(a, Fr.recip(lead), N);
}

// ============================================================================
// Root Finding (for number coefficients)
// ============================================================================

/**
 * Find the distinct rational roots of a polynomial with integer coefficients,
 * in ascending order. Uses the rational root theorem, with exact arithmetic.
 *
 * @throws RangeError if a coefficient is not a safe integer
 */
export function rationalRoots(p: Polynomial<number>): number[] {
  for (const c of p.coeffs) {
    if (!Number.isSafeInteger(c)) {
      throw new RangeError(`rationalRoots: coefficients must be safe integers, got ${c}`);
    }
  }
  const coeffs = polynomial([...p.coeffs]).coeffs;
  if (coeffs.length === 0) return [];

  const lowest = coeffs.findIndex((c) => c !== 0);
  const reduced = coeffs.slice(lowest).map(BigInt); // divided by x^lowest
  const roots = new Set<number>(lowest > 0 ? [0] : []);

  const denominators = factors(Math.abs(coeffs[coeffs.length - 1]));
  for (const num of factors(Math.abs(coeffs[lowest]))) {
    for (const den of denominators) {
      for (const n of [num, -num]) {
        if (mayBeRoot(coeffs, n / den) && isRoot(reduced, BigInt(n), BigInt(den))) {
          roots.add(n / den);
        }
      }
    }
  }
  return [...roots].sort((a, b) => a - b);
}

/**
 * False only when p(x) is further from zero than rounding can explain, which
 * rules out most candidates without bigint arithmetic. The error of Horner's
 * rule, with x itself rounded, is below 3·length·2^-53·Σ|cᵢ||x|ⁱ.
 */
function mayBeRoot(coeffs: readonly number[], x: number): boolean {
  const absX = Math.abs(x);
  let sum = 0;
  let size = 0;
  for (let i = coeffs.length - 1; i >= 0; i--) {
    sum = sum * x + coeffs[i];
    size = size * absX + Math.abs(coeffs[i]);
  }
  return !(Math.abs(sum) > 4 * coeffs.length * Number.EPSILON * size);
}

/** Whether n/d is a root: Horner on Σ cᵢ·nⁱ·d^(degree−i). */
function isRoot(coeffs: readonly bigint[], n: bigint, d: bigint): boolean {
  let sum = 0n;
  let power = 1n;
  for (let i = coeffs.length - 1; i >= 0; i--) {
    sum = sum * n + coeffs[i] * power;
    power *= d;
  }
  return sum === 0n;
}

function factors(n: number): number[] {
  const result: number[] = [];
  for (let i = 1; i * i <= n; i++) {
    if (n % i === 0) {
      result.push(i);
      if (i !== n / i) {
        result.push(n / i);
      }
    }
  }
  return result;
}

// ============================================================================
// Typeclass Instance
// ============================================================================

/**
 * Numeric instance for polynomials over F.
 * Forms the polynomial ring F[x].
 * @impl
 */
export function numericPolynomial<F>(N: Numeric<F>): Numeric<Polynomial<F>> {
  return {
    add: (a, b) => addPoly(a, b, N),
    sub: (a, b) => subPoly(a, b, N),
    mul: (a, b) => mulPoly(a, b, N),
    div: (_a, _b) => {
      throw new RangeError("Polynomial division requires Euclidean division (use divPoly)");
    },
    pow: (a, b) => {
      const n = N.toNumber(coeff(b, 0, N));
      if (degree(polynomial([...b.coeffs], N)) > 0 || !Number.isSafeInteger(n) || n < 0) {
        throw new RangeError(
          "Polynomial pow: exponent must be a constant polynomial with a non-negative integer"
        );
      }
      let result: Polynomial<F> = onePoly(N);
      for (let i = 0; i < n; i++) result = mulPoly(result, a, N);
      return result;
    },
    negate: (a) => negatePoly(a, N),
    abs: (a) => a, // no meaningful abs for polynomials
    signum: (a) => (isZero(a) ? zeroPoly() : onePoly(N)),
    fromNumber: (n) => constant(N.fromNumber(n), N),
    toNumber: (a) => (a.coeffs.length > 0 ? N.toNumber(a.coeffs[0]) : 0),
    zero: zeroPoly,
    one: () => onePoly(N),
  };
}

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Check if two polynomials are equal. `number` coefficients may differ by up to
 * 1e-10; every other coefficient type is compared exactly, including `Complex`.
 */
export function equals<F>(a: Polynomial<F>, b: Polynomial<F>, N: Numeric<F>): boolean {
  const ca = polynomial([...a.coeffs], N).coeffs;
  const cb = polynomial([...b.coeffs], N).coeffs;
  if (ca.length !== cb.length) return false;
  return ca.every((c, i) => {
    if (structurallyEqual(c, cb[i])) return true; // `c - c` is not zero for an interval
    const diff = N.sub(c, cb[i]);
    return typeof diff === "number" ? Math.abs(diff) <= 1e-10 : isZeroCoeffWith(diff, N);
  });
}

/**
 * Pretty-print a polynomial.
 *
 * @param show - How to print a coefficient, for example `rationalToString`.
 *   The default prints `N.toNumber(c)`, which throws for a coefficient
 *   with an imaginary part.
 *   Text other than a plain number is put in parentheses.
 */
export function toString<F>(
  p: Polynomial<F>,
  N: Numeric<F>,
  show: (c: F) => string = (c) => String(N.toNumber(c))
): string {
  let result = "";
  for (let i = p.coeffs.length - 1; i >= 0; i--) {
    if (isZeroCoeffWith(p.coeffs[i], N)) continue;
    const shown = show(p.coeffs[i]);
    const plain = /^-?[\d.]+(?:e[+-]?\d+)?$/.test(shown);
    const negative = plain && shown.startsWith("-");
    let size = plain ? shown.replace(/^-/, "") : `(${shown})`;
    if (i > 0 && size === "1") size = "";
    const power = i === 0 ? "" : i === 1 ? "x" : `x^${i}`;
    if (result === "") result = (negative ? "-" : "") + size + power;
    else result += (negative ? " - " : " + ") + size + power;
  }
  return result === "" ? "0" : result;
}

/**
 * Compose two polynomials: compute p(q(x)).
 */
export function compose<F>(p: Polynomial<F>, q: Polynomial<F>, N: Numeric<F>): Polynomial<F> {
  if (isZero(p)) return zeroPoly();

  // p(q(x)) = c_0 + c_1*q(x) + c_2*q(x)² + ...
  let result = constant(p.coeffs[p.coeffs.length - 1], N);
  for (let i = p.coeffs.length - 2; i >= 0; i--) {
    result = addPoly(mulPoly(result, q, N), constant(p.coeffs[i], N), N);
  }

  return result;
}
