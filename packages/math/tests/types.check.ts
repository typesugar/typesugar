/**
 * Type-level tests, read by `pnpm typecheck` and never run: each
 * `@ts-expect-error` line must be an error, and every other line must compile.
 */
import {
  fixed,
  fixedAdd,
  fixedClamp,
  fixedCompare,
  fixedEquals,
  fixedMul,
  fixedToBigDecimal,
  fixedToString,
  mod,
  modAdd,
  modDiv,
  modEquals,
  modMul,
  money,
  moneyAdd,
  EUR,
  USD,
  type FixedDecimal,
  type Mod,
} from "../src/index.js";

const two = fixed(1, 2);
const four = fixed(1, 4);

const sum: FixedDecimal<2> = fixedAdd(two, two);
fixedMul(sum, two, 2);
fixedToString(two, 2);
// @ts-expect-error different scales
fixedAdd(two, four);
// @ts-expect-error different scales
fixedMul(two, four, 2);
// @ts-expect-error the scale is not the operands' scale
fixedMul(two, two, 4);
// @ts-expect-error different scales
fixedEquals(two, four);
// @ts-expect-error different scales
fixedCompare(two, four);
// @ts-expect-error a bound with a different scale
fixedClamp(two, two, four);
// @ts-expect-error 1.00 is not 0.0100
fixedToString(two, 4);
// @ts-expect-error 1.00 is not 0.0100
fixedToBigDecimal(two, 4);

const scale: number = 3;
fixedAdd(fixed(1, scale), fixed(2, scale)); // a scale known only at run time

const seven = mod(1, 7);
const eleven = mod(1, 11);
const product: Mod<7> = modMul(seven, modAdd(seven, mod(3, 7)));
modEquals(product, seven);
// @ts-expect-error different moduli
modAdd(seven, eleven);
// @ts-expect-error different moduli
modMul(seven, eleven);
// @ts-expect-error different moduli
modDiv(seven, eleven);
// @ts-expect-error different moduli
modEquals(seven, eleven);

const modulus: number = 5;
modAdd(mod(1, modulus), mod(2, modulus));

moneyAdd(money(1n, USD), money(2n, USD));
// @ts-expect-error different currencies
moneyAdd(money(1n, USD), money(2n, EUR));
