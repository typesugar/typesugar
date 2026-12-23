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
export function constant<F>(c: F): Polynomial<F> {
  if (isZeroCoeff(c)) {
    return { coeffs: [] };
  }
  return { coeffs: [c] };
}

/**
 * Create a monomial coeff * x^degree.
 */
export function monomial<F>(coeff: F, degree: number, zero: F): Polynomial<F> {
  if (isZeroCoeff(coeff)) {
    return { coeffs: [] };
  }
  const coeffs = new Array(degree + 1).fill(zero);
  coeffs[degree] = coeff;
  return { coeffs };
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
  return structurallyEqual(c, N.zero());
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
 * Find all rational roots of a polynomial with integer coefficients.
 * Uses the rational root theorem.
 */
export function rationalRoots(p: Polynomial<number>): number[] {
  if (p.coeffs.length === 0) return [];

  const a0 = Math.abs(Math.round(p.coeffs[0]));
  const an = Math.abs(Math.round(p.coeffs[p.coeffs.length - 1]));

  if (a0 === 0) {
    // 0 is a root; factor it out and recurse
    const reduced = polynomial(p.coeffs.slice(1));
    return [0, ...rationalRoots(reduced)];
  }

  const roots: number[] = [];
  const factorsA0 = factors(a0);
  const factorsAn = factors(an);

  for (const p0 of factorsA0) {
    for (const pn of factorsAn) {
      const candidate = p0 / pn;
      for (const sign of [1, -1]) {
        const x = sign * candidate;
        const y = evaluate(p, x, numericNumberLocal);
        if (Math.abs(y) < 1e-10) {
          if (!roots.includes(x)) {
            roots.push(x);
          }
        }
      }
    }
  }

  return roots.sort((a, b) => a - b);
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

// Local copy of numericNumber to avoid circular dependency
const numericNumberLocal: Numeric<number> = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  pow: (a, b) => a ** b,
  negate: (a) => -a,
  abs: Math.abs,
  signum: Math.sign,
  fromNumber: (n) => n,
  toNumber: (a) => a,
  zero: () => 0,
  one: () => 1,
};

// ============================================================================
// Typeclass Instance
// ============================================================================

/**
 * Numeric instance for polynomials over F.
 * Forms the polynomial ring F[x].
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
      const n = N.toNumber(b.coeffs.length > 0 ? b.coeffs[0] : N.zero());
      let result: Polynomial<F> = onePoly(N);
      for (let i = 0; i < Math.round(Math.abs(n)); i++) result = mulPoly(result, a, N);
      return result;
    },
    negate: (a) => negatePoly(a, N),
    abs: (a) => a, // no meaningful abs for polynomials
    signum: (a) => (isZero(a) ? zeroPoly() : onePoly(N)),
    fromNumber: (n) => constant(N.fromNumber(n)),
    toNumber: (a) => (a.coeffs.length > 0 ? N.toNumber(a.coeffs[0]) : 0),
    zero: zeroPoly,
    one: () => onePoly(N),
  };
}

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Check if two polynomials are equal.
 */
export function equals<F>(a: Polynomial<F>, b: Polynomial<F>, N: Numeric<F>): boolean {
  if (a.coeffs.length !== b.coeffs.length) return false;
  for (let i = 0; i < a.coeffs.length; i++) {
    const diff = N.toNumber(N.sub(a.coeffs[i], b.coeffs[i]));
    if (Math.abs(diff) > 1e-10) return false;
  }
  return true;
}

/**
 * Pretty-print a polynomial.
 */
export function toString<F>(p: Polynomial<F>, N: Numeric<F>): string {
  if (p.coeffs.length === 0) return "0";

  const terms: string[] = [];
  for (let i = p.coeffs.length - 1; i >= 0; i--) {
    const c = N.toNumber(p.coeffs[i]);
    if (Math.abs(c) < 1e-10) continue;

    let term = "";
    if (i === 0) {
      term = formatCoeff(c);
    } else if (i === 1) {
      term = formatCoeff(c, true) + "x";
    } else {
      term = formatCoeff(c, true) + "x^" + i;
    }

    if (terms.length > 0 && c > 0) {
      term = "+ " + term;
    } else if (c < 0 && terms.length > 0) {
      term = "- " + formatCoeff(-c, i > 0) + (i > 0 ? "x" : "") + (i > 1 ? "^" + i : "");
    }

    terms.push(term);
  }

  return terms.length > 0 ? terms.join(" ") : "0";
}

function formatCoeff(c: number, hideOne = false): string {
  if (hideOne && Math.abs(c) === 1) return c < 0 ? "-" : "";
  return Number.isInteger(c) ? String(c) : c.toFixed(4);
}

/**
 * Compose two polynomials: compute p(q(x)).
 */
export function compose<F>(p: Polynomial<F>, q: Polynomial<F>, N: Numeric<F>): Polynomial<F> {
  if (isZero(p)) return zeroPoly();

  // p(q(x)) = c_0 + c_1*q(x) + c_2*q(x)² + ...
  let result = constant(p.coeffs[p.coeffs.length - 1]);
  for (let i = p.coeffs.length - 2; i >= 0; i--) {
    result = addPoly(mulPoly(result, q, N), constant(p.coeffs[i]), N);
  }

  return result;
}
