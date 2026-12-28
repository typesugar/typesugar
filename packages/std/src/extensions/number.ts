import type { Range } from "../data/range.js";

/**
 * Number Extension Methods
 *
 * All exported functions take `number` as their first argument,
 * enabling method-call syntax: `(-5).abs()`, `n.clamp(0, 100)`, etc.
 *
 * Inspired by:
 * - Ruby (times, upto, downto, even?, odd?, between?, clamp, abs, round, ceil, floor, digits)
 * - Kotlin (coerceIn, coerceAtLeast, coerceAtMost, rangeTo, downTo, compareTo)
 * - Swift (isMultiple(of:), magnitude, negate)
 * - Rust (clamp, pow, checked_add, saturating_add, wrapping_add)
 * - Python (math module: gcd, lcm, factorial, comb, perm, isqrt)
 * - Scala (to, until, max, min, abs, signum, toByte, toShort, toInt, toLong)
 * - Haskell (div, mod, divMod, quot, rem, gcd, lcm, even, odd)
 * - Most-requested JS/TS: clamp, lerp, remap, isEven, isOdd, random range, ordinal
 */

// ============================================================================
// Math.* Wrappers — Zero-Cost Static Method Extensions
// ============================================================================
// These wrap static Math methods so they can be called as extensions on numbers.
// Example: (-5).abs() instead of Math.abs(-5)
// The transformer inlines these, so there's no overhead.

export function abs(n: number): number {
  return Math.abs(n);
}

export function ceil(n: number): number {
  return Math.ceil(n);
}

export function floor(n: number): number {
  return Math.floor(n);
}

export function round(n: number): number {
  return Math.round(n);
}

export function trunc(n: number): number {
  return Math.trunc(n);
}

export function sqrt(n: number): number {
  return Math.sqrt(n);
}

export function cbrt(n: number): number {
  return Math.cbrt(n);
}

export function sign(n: number): number {
  return Math.sign(n);
}

export function log(n: number): number {
  return Math.log(n);
}

export function log10(n: number): number {
  return Math.log10(n);
}

export function log2(n: number): number {
  return Math.log2(n);
}

export function exp(n: number): number {
  return Math.exp(n);
}

export function sin(n: number): number {
  return Math.sin(n);
}

export function cos(n: number): number {
  return Math.cos(n);
}

export function tan(n: number): number {
  return Math.tan(n);
}

export function asin(n: number): number {
  return Math.asin(n);
}

export function acos(n: number): number {
  return Math.acos(n);
}

export function atan(n: number): number {
  return Math.atan(n);
}

export function sinh(n: number): number {
  return Math.sinh(n);
}

export function cosh(n: number): number {
  return Math.cosh(n);
}

export function tanh(n: number): number {
  return Math.tanh(n);
}

// Binary Math functions with number as first argument
// Note: pow, min, max are NOT included here because they conflict with
// the generic typeclass versions in typeclasses/numeric-ops.ts.
// Use (2).pow(3) via the Numeric typeclass, or Math.pow directly.

export function atan2(y: number, x: number): number {
  return Math.atan2(y, x);
}

export function hypot(a: number, b: number): number {
  return Math.hypot(a, b);
}

// ============================================================================
// Arithmetic & Rounding (Custom)
// ============================================================================

export function clamp(n: number, min: number, max: number): number {
  return n < min ? min : n > max ? max : n;
}

export function lerp(start: number, end: number, t: number): number {
  return start + (end - start) * t;
}

export function inverseLerp(start: number, end: number, value: number): number {
  return start === end ? 0 : (value - start) / (end - start);
}

export function remap(
  n: number,
  fromMin: number,
  fromMax: number,
  toMin: number,
  toMax: number
): number {
  const t = inverseLerp(fromMin, fromMax, n);
  return lerp(toMin, toMax, t);
}

/** `n` with its decimal point moved, which `n * 10 ** places` gets wrong: 1.1 * 100 is 110.00000000000001. */
function movePoint(n: number, places: number): number {
  const [digits, exponent = "0"] = String(n).split("e");
  return Number(`${digits}e${Number(exponent) + places}`);
}

function atDecimals(round: (n: number) => number, n: number, decimals: number): number {
  if (!Number.isFinite(n)) return n;
  const places = Math.trunc(decimals);
  const [digits, exponent = "0"] = String(n).split("e");
  const printed = (digits.split(".")[1]?.length ?? 0) - Number(exponent);
  // Shifting can lose the last digit of a long number, and overflow for a large one.
  if (printed <= places) return n;
  return movePoint(round(movePoint(n, places)), -places);
}

// roundTo/ceilTo/floorTo/truncTo round the number as it is printed, so a number
// that already has that many decimals doesn't change: ceilTo(1.1, 2) is 1.1.
export function roundTo(n: number, decimals: number): number {
  return atDecimals(Math.round, n, decimals);
}

export function ceilTo(n: number, decimals: number): number {
  return atDecimals(Math.ceil, n, decimals);
}

export function floorTo(n: number, decimals: number): number {
  return atDecimals(Math.floor, n, decimals);
}

export function truncTo(n: number, decimals: number): number {
  return atDecimals(Math.trunc, n, decimals);
}

export function snap(n: number, step: number): number {
  return Math.round(n / step) * step;
}

// ============================================================================
// Predicates
// ============================================================================

export function isEven(n: number): boolean {
  return n % 2 === 0;
}

export function isOdd(n: number): boolean {
  return Math.abs(n % 2) === 1;
}

export function isPositive(n: number): boolean {
  return n > 0;
}

export function isNegative(n: number): boolean {
  return n < 0;
}

export function isZero(n: number): boolean {
  return n === 0;
}

export function isInteger(n: number): boolean {
  return Number.isInteger(n);
}

export function isFiniteNum(n: number): boolean {
  return Number.isFinite(n);
}

export function isNaN_(n: number): boolean {
  return Number.isNaN(n);
}

export function isBetween(n: number, min: number, max: number): boolean {
  return n >= min && n <= max;
}

export function isMultipleOf(n: number, divisor: number): boolean {
  return divisor !== 0 && n % divisor === 0;
}

export function isPrime(n: number): boolean {
  if (!Number.isInteger(n) || n < 2) return false;
  if (n < 4) return true;
  if (n % 2 === 0 || n % 3 === 0) return false;
  for (let i = 5; i * i <= n; i += 6) {
    if (n % i === 0 || n % (i + 2) === 0) return false;
  }
  return true;
}

export function isPerfectSquare(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && isqrt(n) ** 2 === n;
}

/** True for 1, 2, 4, 8, ... (any integer power of two, not limited to 32 bits). */
export function isPowerOfTwo(n: number): boolean {
  if (!Number.isInteger(n) || n < 1) return false;
  while (n % 2 === 0) n /= 2;
  return n === 1;
}

// ============================================================================
// Number Theory (Python math, Haskell Prelude)
// ============================================================================

export function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) {
    [a, b] = [b, a % b];
  }
  return a;
}

export function lcm(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : Math.abs((a / gcd(a, b)) * b);
}

/** Infinity from 171 up, where the result is too large for a number. */
export function factorial(n: number): number {
  if (n < 0) throw new RangeError("factorial of negative number");
  if (!Number.isInteger(n)) throw new RangeError("factorial requires an integer");
  if (n > 170) return Infinity;
  let result = 1;
  for (let i = 2; i <= n; i++) result *= i;
  return result;
}

/** Infinity from 1477 up, where the result is too large for a number. */
export function fibonacci(n: number): number {
  if (n < 0) throw new RangeError("fibonacci of negative number");
  if (!Number.isInteger(n)) throw new RangeError("fibonacci requires an integer");
  if (n > 1476) return Infinity;
  let [a, b] = [0, 1];
  for (let i = 0; i < n; i++) [a, b] = [b, a + b];
  return a;
}

export function nCr(n: number, r: number): number {
  if (r < 0 || r > n) return 0;
  if (r === 0 || r === n) return 1;
  r = Math.min(r, n - r);
  let result = 1;
  for (let i = 0; i < r; i++) {
    result = (result * (n - i)) / (i + 1);
  }
  return Math.round(result);
}

export function nPr(n: number, r: number): number {
  if (r < 0 || r > n) return 0;
  let result = 1;
  for (let i = 0; i < r; i++) result *= n - i;
  return result;
}

export function isqrt(n: number): number {
  if (n < 0) throw new RangeError("isqrt of negative number");
  const s = Math.floor(Math.sqrt(n));
  // Math.sqrt rounds, which can carry it up to the next integer.
  return s * s > n ? s - 1 : s;
}

export function digits(n: number, base: number = 10): number[] {
  if (!Number.isInteger(n)) throw new TypeError("digits requires an integer");
  if (!Number.isInteger(base) || base < 2)
    throw new RangeError("digits base must be an integer >= 2");
  n = Math.abs(n);
  if (n === 0) return [0];
  const result: number[] = [];
  while (n > 0) {
    result.unshift(n % base);
    n = Math.floor(n / base);
  }
  return result;
}

export function digitSum(n: number): number {
  return digits(n).reduce((a, b) => a + b, 0);
}

export function divisors(n: number): number[] {
  if (!Number.isInteger(n)) throw new RangeError("divisors requires an integer");
  n = Math.abs(n);
  if (n === 0) return [];
  const result: number[] = [];
  for (let i = 1; i * i <= n; i++) {
    if (n % i === 0) {
      result.push(i);
      if (i !== n / i) result.push(n / i);
    }
  }
  return result.sort((a, b) => a - b);
}

// ============================================================================
// Conversion & Formatting
// ============================================================================

// toBin/toOct/toHex: the integer part of `n` in that base, with a leading "-"
// for negatives (no 32-bit wrap-around: toHex(2 ** 32) is "100000000" and
// toHex(-1) is "-1").
export function toBin(n: number): string {
  return Math.trunc(n).toString(2);
}

export function toOct(n: number): string {
  return Math.trunc(n).toString(8);
}

export function toHex(n: number): string {
  return Math.trunc(n).toString(16);
}

export function toBase(n: number, base: number): string {
  return n.toString(base);
}

export function toOrdinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = Math.abs(n) % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** The integer part of `n` in English. Throws beyond `Number.MAX_SAFE_INTEGER`, where the digits aren't exact. */
export function toWords(n: number): string {
  if (n === 0) return "zero";
  if (!Number.isFinite(n)) return String(n);

  const ones = [
    "",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
  ];
  const tens = [
    "",
    "",
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
  ];

  // The fractional part is dropped (toward zero): toWords(-1.5) is "negative one",
  // toWords(-0.5) is "zero".
  n = Math.trunc(n);
  if (n === 0) return "zero";
  if (!Number.isSafeInteger(n)) throw new RangeError("toWords requires a safe integer");
  const negative = n < 0;
  n = Math.abs(n);

  if (n < 20) return (negative ? "negative " : "") + ones[n];
  if (n < 100)
    return (
      (negative ? "negative " : "") + tens[Math.floor(n / 10)] + (n % 10 ? "-" + ones[n % 10] : "")
    );
  if (n < 1000)
    return (
      (negative ? "negative " : "") +
      ones[Math.floor(n / 100)] +
      " hundred" +
      (n % 100 ? " and " + toWords(n % 100) : "")
    );

  const scales = ["", "thousand", "million", "billion", "trillion", "quadrillion"];
  const parts: string[] = [];
  let scaleIdx = 0;
  while (n > 0) {
    const chunk = n % 1000;
    if (chunk > 0) {
      parts.unshift(toWords(chunk) + (scales[scaleIdx] ? " " + scales[scaleIdx] : ""));
    }
    n = Math.floor(n / 1000);
    scaleIdx++;
  }

  return (negative ? "negative " : "") + parts.join(", ");
}

export function toRoman(n: number): string {
  if (n <= 0 || n >= 4000 || !Number.isInteger(n))
    throw new RangeError("Roman numerals require 1-3999");

  const vals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
  const syms = ["M", "CM", "D", "CD", "C", "XC", "L", "XL", "X", "IX", "V", "IV", "I"];
  let result = "";
  for (let i = 0; i < vals.length; i++) {
    while (n >= vals[i]) {
      result += syms[i];
      n -= vals[i];
    }
  }
  return result;
}

export function padStart(n: number, length: number, fill: string = "0"): string {
  return String(n).padStart(length, fill);
}

export function toPercent(n: number, decimals: number = 0): string {
  return (n * 100).toFixed(decimals) + "%";
}

export function toFileSize(bytes: number, decimals: number = 2): string {
  if (!Number.isFinite(bytes)) return `${bytes} B`;
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB"];
  const abs = Math.abs(bytes);
  // Values below 1 B stay in bytes; beyond PB stay in PB.
  let i = abs < 1 ? 0 : Math.min(sizes.length - 1, Math.floor(Math.log(abs) / Math.log(k)));
  const inUnit = (): number => parseFloat((bytes / k ** i).toFixed(decimals));
  // Rounding can reach the next unit: 1024 KB is 1 MB.
  if (Math.abs(inUnit()) >= k && i < sizes.length - 1) i++;
  return inUnit() + " " + sizes[i];
}

export function toDuration(ms: number): string {
  if (ms < 0) return `-${toDuration(-ms)}`;
  if (ms < 1000) return `${ms}ms`;
  const seconds = (ms / 1000).toFixed(1);
  if (seconds !== "60.0" && ms < 60_000) return `${seconds}s`;
  const total = Math.max(60, Math.floor(ms / 1000));
  if (total < 3600) return `${Math.floor(total / 60)}m ${total % 60}s`;
  return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m`;
}

export function toCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs < 1e3 || !Number.isFinite(n)) return String(n);
  const units = ["K", "M", "B", "T"];
  // Take the next unit when rounding reaches it: 999,999 is 1.0M, not 1000.0K.
  const i = units.findIndex((_, u) => Number((abs / 1000 ** (u + 1)).toFixed(1)) < 1000);
  const unit = i === -1 ? units.length - 1 : i;
  return (n / 1000 ** (unit + 1)).toFixed(1) + units[unit];
}

// ============================================================================
// Iteration (Ruby times/upto/downto, Kotlin rangeTo, Scala to/until)
// ============================================================================

/**
 * Creates an inclusive Range from this number to end.
 * The Range is lazy — use `.toArray()` to materialize.
 *
 * @example
 * (1).to(5)                    // Range { 1..5 inclusive }
 * (1).to(10).step(2).toArray() // [1, 3, 5, 7, 9]
 * (1).to(5).contains(3)        // true
 */
export function to(n: number, end: number): Range {
  const range = { start: n, end, stride: 1, inclusive: true };
  return range satisfies Omit<Range, keyof TypesugarRangeMethods> as Range;
}

/**
 * Creates an exclusive Range from this number to end (end not included).
 * The Range is lazy — use `.toArray()` to materialize.
 *
 * @example
 * (1).until(5)                    // Range { 1..<5 exclusive }
 * (1).until(10).step(2).toArray() // [1, 3, 5, 7, 9]
 * (0).until(arr.length)           // common pattern for array indices
 */
export function until(n: number, end: number): Range {
  return { ...to(n, end), inclusive: false };
}

export function times<T>(n: number, fn: (i: number) => T): T[] {
  const result: T[] = [];
  for (let i = 0; i < n; i++) result.push(fn(i));
  return result;
}

export function timesVoid(n: number, fn: (i: number) => void): void {
  for (let i = 0; i < n; i++) fn(i);
}

export function* upTo(start: number, end: number, step: number = 1): Generator<number> {
  if (!(step > 0)) throw new RangeError("upTo step must be positive");
  for (let i = start; i <= end; i += step) yield i;
}

export function* downTo(start: number, end: number, step: number = 1): Generator<number> {
  if (!(step > 0)) throw new RangeError("downTo step must be positive");
  for (let i = start; i >= end; i -= step) yield i;
}

export function rangeTo(start: number, end: number, step?: number): number[] {
  const s = step ?? (start <= end ? 1 : -1);
  if (s === 0 || Number.isNaN(s)) throw new RangeError("rangeTo step must be non-zero");
  const result: number[] = [];
  if (s > 0) {
    for (let i = start; i <= end; i += s) result.push(i);
  } else {
    for (let i = start; i >= end; i += s) result.push(i);
  }
  return result;
}

export function rangeUntil(start: number, end: number, step?: number): number[] {
  const s = step ?? (start <= end ? 1 : -1);
  if (s === 0 || Number.isNaN(s)) throw new RangeError("rangeUntil step must be non-zero");
  const result: number[] = [];
  if (s > 0) {
    for (let i = start; i < end; i += s) result.push(i);
  } else {
    for (let i = start; i > end; i += s) result.push(i);
  }
  return result;
}

// ============================================================================
// Saturating & Wrapping Arithmetic (Rust)
// ============================================================================

/** `a + b`, held at `max` and at `Number.MIN_SAFE_INTEGER`. */
export function saturatingAdd(a: number, b: number, max: number = Number.MAX_SAFE_INTEGER): number {
  return clamp(a + b, Number.MIN_SAFE_INTEGER, max);
}

/** `a - b`, held at `min` and at `Number.MAX_SAFE_INTEGER`. */
export function saturatingSub(a: number, b: number, min: number = Number.MIN_SAFE_INTEGER): number {
  return clamp(a - b, min, Number.MAX_SAFE_INTEGER);
}

export function wrappingAdd(a: number, b: number, bits: number = 32): number {
  const max = 2 ** bits;
  return (((a + b) % max) + max) % max;
}

export function wrappingSub(a: number, b: number, bits: number = 32): number {
  const max = 2 ** bits;
  return (((a - b) % max) + max) % max;
}

// ============================================================================
// Random (commonly requested in JS/TS)
// ============================================================================

export function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function randomFloat(min: number, max: number): number {
  return Math.random() * (max - min) + min;
}

// ============================================================================
// Aggregate — collect all into a namespace-like object for extension
// ============================================================================

export const NumberExt = {
  // Math.* wrappers
  abs,
  ceil,
  floor,
  round,
  trunc,
  sqrt,
  cbrt,
  sign,
  log,
  log10,
  log2,
  exp,
  sin,
  cos,
  tan,
  asin,
  acos,
  atan,
  sinh,
  cosh,
  tanh,
  atan2,
  hypot,
  // Note: pow, min, max come from typeclasses/numeric-ops.ts
  // Custom extensions
  clamp,
  lerp,
  inverseLerp,
  remap,
  roundTo,
  ceilTo,
  floorTo,
  truncTo,
  snap,
  isEven,
  isOdd,
  isPositive,
  isNegative,
  isZero,
  isInteger,
  isFiniteNum,
  isNaN_,
  isBetween,
  isMultipleOf,
  isPrime,
  isPerfectSquare,
  isPowerOfTwo,
  gcd,
  lcm,
  factorial,
  fibonacci,
  nCr,
  nPr,
  isqrt,
  digits,
  digitSum,
  divisors,
  toBin,
  toOct,
  toHex,
  toBase,
  toOrdinal,
  toWords,
  toRoman,
  padStart,
  toPercent,
  toFileSize,
  toDuration,
  toCompact,
  times,
  timesVoid,
  upTo,
  downTo,
  to,
  until,
  rangeTo,
  rangeUntil,
  saturatingAdd,
  saturatingSub,
  wrappingAdd,
  wrappingSub,
  randomInt,
  randomFloat,
} as const;
