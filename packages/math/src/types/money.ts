/**
 * Money - Type-Safe Currency with Integer Minor Units
 *
 * A branded bigint representing monetary values in their smallest unit (e.g., cents).
 * The functions here reject mixed currencies at compile time. Plain operators don't:
 * `usd + eur` compiles and gives a `bigint`, so use moneyAdd and moneySub.
 *
 * @example
 * ```typescript
 * import { money, USD, EUR, moneyFormat, moneyAllocate } from "@typesugar/math";
 *
 * const price = money(1299, USD);     // $12.99 (stored as 1299 cents)
 * const shipping = money(500, USD);   // $5.00
 * const total = moneyAdd(price, shipping); // $17.99
 *
 * const euros = money(999, EUR);
 * // moneyAdd(price, euros);          // Type error: can't mix USD and EUR
 *
 * // Fair allocation (handles remainders correctly)
 * const [a, b, c] = moneyAllocate(total, [1, 1, 1], USD);
 * // a = 600, b = 600, c = 599 (1799 cents split 3 ways)
 * ```
 *
 * @packageDocumentation
 */

import type { Numeric, Ord, Eq } from "@typesugar/std";
import { makeOrd } from "@typesugar/std";
import type { CurrencyDef } from "./currencies.js";

import { currencyScaleFactor } from "./currencies.js";
import { roundBigInt, roundDiv, type RoundingMode, DEFAULT_ROUNDING_MODE } from "./rounding.js";
import { decimalOfNumber, formattable, parseDecimalString } from "./decimal-string.js";

/**
 * Money type branded by currency.
 *
 * Internally stored as bigint minor units (cents, pence, etc.).
 * The __currency phantom type ensures compile-time currency safety.
 *
 * @typeParam C - Currency definition (e.g., typeof USD, typeof EUR)
 *
 * @example
 * ```typescript
 * type USD_Money = Money<typeof USD>;
 * type EUR_Money = Money<typeof EUR>;
 *
 * declare const usd: USD_Money;
 * declare const eur: EUR_Money;
 *
 * moneyAdd(usd, usd); // OK
 * moneyAdd(usd, eur); // Type error
 * ```
 */
export type Money<C extends CurrencyDef> = bigint & { readonly __currency: C };

/**
 * Create Money from minor units (cents, pence, etc.).
 *
 * @param minorUnits - Amount in smallest currency unit; a number must be an integer
 * @param currency - Currency definition
 * @returns Branded Money value
 *
 * @example
 * ```typescript
 * money(1299, USD);  // $12.99
 * money(1000, JPY);  // ¥1000 (JPY has 0 minor units)
 * ```
 */
export function money<C extends CurrencyDef>(minorUnits: bigint | number, _currency: C): Money<C> {
  if (typeof minorUnits === "number" && !Number.isInteger(minorUnits)) {
    throw new RangeError(
      `Money: minor units must be an integer, got ${minorUnits} (use moneyFromMajor to round)`
    );
  }
  return BigInt(minorUnits) as Money<C>;
}

/**
 * Create Money from a major unit amount (dollars, euros, etc.). A number is
 * read as the decimal it prints as, then rounded once.
 *
 * @param majorUnits - Amount in major currency unit (e.g., dollars)
 * @param currency - Currency definition
 * @param mode - Rounding mode for fractional amounts
 * @returns Branded Money value
 *
 * @example
 * ```typescript
 * moneyFromMajor(12.99, USD);   // 1299 cents
 * moneyFromMajor(12.995, USD);  // 1300 cents (rounded)
 * ```
 */
export function moneyFromMajor<C extends CurrencyDef>(
  majorUnits: number | string,
  currency: C,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): Money<C> {
  if (typeof majorUnits === "string") {
    return moneyFromString(majorUnits, currency, mode);
  }
  const { unscaled, scale } = decimalOfNumber(majorUnits, "Money");
  return roundBigInt(unscaled, currency.minorUnits, scale, mode) as Money<C>;
}

/**
 * Parse Money from a string like "12.99" or "1,234.56".
 */
function moneyFromString<C extends CurrencyDef>(
  s: string,
  currency: C,
  mode: RoundingMode
): Money<C> {
  const { unscaled, scale } = parseMoneyString(s, currency);
  return roundBigInt(unscaled, currency.minorUnits, scale, mode) as Money<C>;
}

/** `1,234,567.89` — comma is only ever a thousands separator, in groups of 3. */
const GROUPED_RE = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;

/**
 * Exact, strict money-string parse (MU-10). Accepts an optional sign, the
 * currency's own symbol or code as a prefix or suffix (`-$1,234.56`,
 * `1234.56 USD`), and a plain decimal (exponent allowed) or a decimal with
 * comma thousands separators. Everything else throws — in particular
 * comma-decimal input such as `1.234,56`, which used to be read as 1.23, and
 * accounting negatives such as `(12.34)`, which used to come back positive.
 * No float round-trip, so amounts above 2^53 minor units stay exact.
 */
function parseMoneyString(
  input: string,
  currency: CurrencyDef
): { unscaled: bigint; scale: number } {
  const fail = (): never => {
    throw new RangeError(`Money: invalid ${currency.code} amount "${input}"`);
  };
  let t = input.trim();
  let negative = false;
  let signSeen = false;
  const takeSign = (): void => {
    if (t.startsWith("-") || t.startsWith("+")) {
      if (signSeen) fail();
      signSeen = true;
      negative = t.startsWith("-");
      t = t.slice(1).trimStart();
    }
  };
  const affixes = [currency.symbol, currency.code]
    .filter((a) => a.length > 0)
    .sort((a, b) => b.length - a.length);

  takeSign();
  let prefixed = false;
  for (const a of affixes) {
    if (t.startsWith(a)) {
      t = t.slice(a.length).trimStart();
      prefixed = true;
      break;
    }
  }
  takeSign();
  if (!prefixed) {
    for (const a of affixes) {
      if (t.endsWith(a)) {
        t = t.slice(0, t.length - a.length).trimEnd();
        break;
      }
    }
  }

  if (t.includes(",")) {
    if (!GROUPED_RE.test(t)) fail();
    t = t.replace(/,/g, "");
  }
  if (t.startsWith("-") || t.startsWith("+")) fail();
  let parsed: { unscaled: bigint; scale: number };
  try {
    parsed = parseDecimalString(t, "Money");
  } catch {
    return fail();
  }
  return { unscaled: negative ? -parsed.unscaled : parsed.unscaled, scale: parsed.scale };
}

/**
 * Get the raw minor units value from Money.
 */
export function moneyMinorUnits<C extends CurrencyDef>(m: Money<C>): bigint {
  return m as bigint;
}

/**
 * Convert Money to major units as a number.
 *
 * @example
 * ```typescript
 * moneyToMajor(money(1299, USD), USD);  // 12.99
 * ```
 */
export function moneyToMajor<C extends CurrencyDef>(m: Money<C>, currency: C): number {
  return Number(m) / Number(currencyScaleFactor(currency));
}

/**
 * Format Money for display using Intl.NumberFormat.
 *
 * @example
 * ```typescript
 * moneyFormat(money(1299, USD), USD);           // "$12.99"
 * moneyFormat(money(1299, USD), USD, "de-DE");  // "12,99 $"
 * ```
 */
export function moneyFormat<C extends CurrencyDef>(
  m: Money<C>,
  currency: C,
  locale?: string,
  options?: Intl.NumberFormatOptions
): string {
  const opts: Intl.NumberFormatOptions = {
    style: "currency",
    currency: currency.code,
    minimumFractionDigits: currency.minorUnits,
    maximumFractionDigits: currency.minorUnits,
    ...options,
  };
  return new Intl.NumberFormat(locale, opts).format(formattable(moneyToString(m, currency)));
}

/**
 * Format Money as a simple string without locale formatting.
 *
 * @example
 * ```typescript
 * moneyToString(money(1299, USD), USD);  // "12.99"
 * moneyToString(money(-500, USD), USD);  // "-5.00"
 * ```
 */
export function moneyToString<C extends CurrencyDef>(m: Money<C>, currency: C): string {
  const scaleFactor = currencyScaleFactor(currency);
  const minorUnits = currency.minorUnits;

  if (minorUnits === 0) {
    return m.toString();
  }

  const negative = m < 0n;
  const abs = negative ? -m : m;
  const absStr = abs.toString().padStart(minorUnits + 1, "0");

  const intPart = absStr.slice(0, absStr.length - minorUnits) || "0";
  const fracPart = absStr.slice(absStr.length - minorUnits);

  return (negative ? "-" : "") + intPart + "." + fracPart;
}

/**
 * Add two Money values of the same currency.
 */
export function moneyAdd<C extends CurrencyDef>(a: Money<C>, b: Money<C>): Money<C> {
  return ((a as bigint) + (b as bigint)) as Money<C>;
}

/**
 * Subtract two Money values of the same currency.
 */
export function moneySub<C extends CurrencyDef>(a: Money<C>, b: Money<C>): Money<C> {
  return ((a as bigint) - (b as bigint)) as Money<C>;
}

/**
 * Negate a Money value.
 */
export function moneyNegate<C extends CurrencyDef>(m: Money<C>): Money<C> {
  return -m as Money<C>;
}

/**
 * Get the absolute value of Money.
 */
export function moneyAbs<C extends CurrencyDef>(m: Money<C>): Money<C> {
  return (m < 0n ? -m : m) as Money<C>;
}

/**
 * Scale Money by a number (useful for quantities, percentages). The factor is
 * read as the decimal it prints as, so for a third use `moneyDivide(m, 3, …)`,
 * not `moneyScale(m, 1 / 3, …)`.
 *
 * @example
 * ```typescript
 * const price = money(1000, USD);  // $10.00
 * moneyScale(price, 3, USD);       // $30.00 (quantity 3)
 * moneyScale(price, 0.1, USD);     // $1.00 (10% of price)
 * ```
 */
export function moneyScale<C extends CurrencyDef>(
  m: Money<C>,
  factor: number | bigint,
  _currency: C,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): Money<C> {
  if (typeof factor === "bigint") {
    return ((m as bigint) * factor) as Money<C>;
  }

  const { unscaled, scale } = decimalOfNumber(factor, "moneyScale");
  return roundBigInt((m as bigint) * unscaled, 0, scale, mode) as Money<C>;
}

/**
 * Divide Money by a number.
 */
export function moneyDivide<C extends CurrencyDef>(
  m: Money<C>,
  divisor: number | bigint,
  _currency: C,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): Money<C> {
  if (divisor === 0 || divisor === 0n) {
    throw new RangeError("Money division by zero");
  }

  if (typeof divisor === "bigint") {
    // Exact integer division, rounded with the shared primitive (MU-8: the
    // hand-rolled copy compared against a floored divisor/2 and sent
    // HALF_CEIL / HALF_FLOOR to HALF_UP).
    return roundDiv(m as bigint, divisor, mode) as Money<C>;
  }

  // m / (unscaled · 10^-scale)
  const { unscaled, scale } = decimalOfNumber(divisor, "moneyDivide");
  return (
    scale >= 0
      ? roundDiv((m as bigint) * 10n ** BigInt(scale), unscaled, mode)
      : roundDiv(m as bigint, unscaled * 10n ** BigInt(-scale), mode)
  ) as Money<C>;
}

/**
 * Compare two Money values of the same currency.
 */
export function moneyCompare<C extends CurrencyDef>(a: Money<C>, b: Money<C>): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Check if two Money values are equal.
 */
export function moneyEquals<C extends CurrencyDef>(a: Money<C>, b: Money<C>): boolean {
  return a === b;
}

/**
 * Check if Money is zero.
 */
export function moneyIsZero<C extends CurrencyDef>(m: Money<C>): boolean {
  return m === 0n;
}

/**
 * Check if Money is positive.
 */
export function moneyIsPositive<C extends CurrencyDef>(m: Money<C>): boolean {
  return m > 0n;
}

/**
 * Check if Money is negative.
 */
export function moneyIsNegative<C extends CurrencyDef>(m: Money<C>): boolean {
  return m < 0n;
}

/**
 * Get the minimum of two Money values.
 */
export function moneyMin<C extends CurrencyDef>(a: Money<C>, b: Money<C>): Money<C> {
  return a < b ? a : b;
}

/**
 * Get the maximum of two Money values.
 */
export function moneyMax<C extends CurrencyDef>(a: Money<C>, b: Money<C>): Money<C> {
  return a > b ? a : b;
}

/**
 * Allocate Money fairly according to ratios (Foemmel's conundrum).
 *
 * This handles the problem of splitting money that can't be divided evenly.
 * The remainder is distributed one unit at a time to the first portions.
 *
 * @param m - Money to allocate
 * @param ratios - Array of ratio weights
 * @param currency - Currency definition
 * @returns Array of Money portions that sum exactly to the input
 *
 * @example
 * ```typescript
 * // Split $10.00 three ways
 * moneyAllocate(money(1000, USD), [1, 1, 1], USD);
 * // Returns [334, 333, 333] (cents) — first person gets the extra cent
 *
 * // Split $100.00 as 50/30/20
 * moneyAllocate(money(10000, USD), [50, 30, 20], USD);
 * // Returns [5000, 3000, 2000] (cents)
 *
 * // Split $10.01 two ways
 * moneyAllocate(money(1001, USD), [1, 1], USD);
 * // Returns [501, 500] (cents)
 * ```
 */
export function moneyAllocate<C extends CurrencyDef>(
  m: Money<C>,
  ratios: readonly number[],
  _currency: C
): Money<C>[] {
  if (ratios.length === 0) {
    return [];
  }

  // Read each ratio as the decimal it prints as (0.3 is 3/10, not the
  // nearest double), then scale all of them to integers on a common scale, so
  // fractional ratios work (MU-12: `BigInt(0.3)` threw).
  const parsed = ratios.map((r) => {
    if (!Number.isFinite(r) || r < 0) {
      throw new RangeError(`Money.allocate: ratios must be finite and >= 0, got ${r}`);
    }
    return parseDecimalString(String(r), "Money.allocate");
  });
  const maxScale = Math.max(...parsed.map((p) => p.scale));
  const weights = parsed.map((p) => p.unscaled * 10n ** BigInt(maxScale - p.scale));
  const total = weights.reduce((sum, w) => sum + w, 0n);
  if (total === 0n) {
    throw new RangeError("Money.allocate: ratios sum to zero");
  }

  // Largest-remainder method on |amount|: floor each exact share, then hand
  // the leftover units one each to the largest fractional remainders (ties by
  // position). A zero-ratio entry has remainder 0 and so never receives a
  // leftover unit (MU-12: leftovers used to go to index 0, 1, … regardless).
  const amount = m as bigint;
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const results = weights.map((w) => (abs * w) / total);
  const remainders = weights.map((w, i) => ({ i, r: (abs * w) % total }));
  let leftover = abs - results.reduce((sum, x) => sum + x, 0n);
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (let k = 0; leftover > 0n; k++) {
    results[remainders[k].i] += 1n;
    leftover -= 1n;
  }
  if (negative) {
    for (let i = 0; i < results.length; i++) results[i] = -results[i];
  }

  return results as Money<C>[];
}

/**
 * Allocate Money into n equal parts.
 *
 * @example
 * ```typescript
 * moneySplit(money(1000, USD), 3, USD);
 * // Returns [334, 333, 333] (cents)
 * ```
 */
export function moneySplit<C extends CurrencyDef>(m: Money<C>, n: number, currency: C): Money<C>[] {
  if (n <= 0 || !Number.isInteger(n)) {
    throw new RangeError("Money.split: n must be a positive integer");
  }
  const ratios = Array(n).fill(1);
  return moneyAllocate(m, ratios, currency);
}

/**
 * Convert Money from one currency to another using an exchange rate.
 *
 * @param m - Source money
 * @param rate - Exchange rate (target per source, e.g., 0.85 EUR per USD)
 * @param fromCurrency - Source currency
 * @param toCurrency - Target currency
 * @param mode - Rounding mode
 * @returns Money in the target currency
 *
 * @example
 * ```typescript
 * const usd = money(1000, USD);  // $10.00
 * const eur = moneyConvert(usd, 0.85, USD, EUR);  // €8.50
 * ```
 */
export function moneyConvert<From extends CurrencyDef, To extends CurrencyDef>(
  m: Money<From>,
  rate: number,
  fromCurrency: From,
  toCurrency: To,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): Money<To> {
  // m · 10^-from · rate, rounded once to the target's minor units
  const { unscaled, scale } = decimalOfNumber(rate, "moneyConvert");
  return roundBigInt(
    (m as bigint) * unscaled,
    toCurrency.minorUnits,
    fromCurrency.minorUnits + scale,
    mode
  ) as Money<To>;
}

/**
 * Create a Numeric typeclass instance for Money<C>.
 *
 * Note: Multiplication is not meaningful for Money (dollars × dollars = ?).
 * Use moneyScale for scaling by quantities.
 *
 * The mul operation is included for typeclass compatibility but represents
 * treating the right operand's major units as a scalar. `mul` and `div` round
 * half to even.
 */
export function moneyNumeric<C extends CurrencyDef>(currency: C): Numeric<Money<C>> {
  return {
    add: (a, b) => moneyAdd(a, b),
    sub: (a, b) => moneySub(a, b),
    mul: (a, b) => {
      return roundDiv((a as bigint) * (b as bigint), currencyScaleFactor(currency)) as Money<C>;
    },
    div: (a, b) => {
      if ((b as bigint) === 0n) throw new RangeError("Money division by zero");
      return roundDiv((a as bigint) * currencyScaleFactor(currency), b as bigint) as Money<C>;
    },
    pow: (_a, _b) => {
      throw new RangeError("Exponentiation is not meaningful for monetary values");
    },
    negate: moneyNegate,
    abs: moneyAbs,
    signum: (m) => moneyFromMajor(moneyCompare(m, moneyZero(currency)), currency),
    fromNumber: (n) => moneyFromMajor(n, currency),
    toNumber: (m) => moneyToMajor(m, currency),
    zero: () => money(0n, currency),
    one: () => money(currencyScaleFactor(currency), currency),
  };
}

/**
 * Create an Eq typeclass instance for Money<C>.
 * @impl
 */
export function moneyEq<C extends CurrencyDef>(): Eq<Money<C>> {
  return {
    equals: moneyEquals,
    notEquals: (a, b) => !moneyEquals(a, b),
  };
}

/**
 * Create an Ord typeclass instance for Money<C>.
 * @impl
 */
export function moneyOrd<C extends CurrencyDef>(): Ord<Money<C>> {
  return makeOrd(moneyCompare);
}

/**
 * Sum an array of Money values.
 */
export function moneySum<C extends CurrencyDef>(
  values: readonly Money<C>[],
  _currency: C
): Money<C> {
  let total = 0n;
  for (const v of values) {
    total += v as bigint;
  }
  return total as Money<C>;
}

/**
 * Create Money representing zero in a currency.
 */
export function moneyZero<C extends CurrencyDef>(currency: C): Money<C> {
  return money(0n, currency);
}

/**
 * Calculate percentage of a Money value.
 *
 * @example
 * ```typescript
 * const price = money(10000, USD);  // $100.00
 * moneyPercentage(price, 15, USD);  // $15.00 (15%)
 * ```
 */
export function moneyPercentage<C extends CurrencyDef>(
  m: Money<C>,
  percent: number,
  _currency: C,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): Money<C> {
  const { unscaled, scale } = decimalOfNumber(percent, "moneyPercentage");
  return roundBigInt((m as bigint) * unscaled, 0, scale + 2, mode) as Money<C>;
}

/**
 * Add a percentage to a Money value (useful for tax).
 *
 * @example
 * ```typescript
 * const price = money(10000, USD);     // $100.00
 * moneyAddPercentage(price, 8.25, USD); // $108.25 (price + 8.25% tax)
 * ```
 */
export function moneyAddPercentage<C extends CurrencyDef>(
  m: Money<C>,
  percent: number,
  currency: C,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): Money<C> {
  const addition = moneyPercentage(m, percent, currency, mode);
  return moneyAdd(m, addition);
}
