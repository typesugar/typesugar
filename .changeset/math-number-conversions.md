---
"@typesugar/math": patch
---

Conversions between the exact types and `number` no longer lose values:

- `rationalFromNumber(x, max)` returns the closest fraction within the bound when none converts back to `x`.
  `rationalFromNumber(1e-16, 10n ** 20n)` gave 0; it now gives 1/10000000000000000. With a bound of about 10^16 or more,
  float noise is kept: `0.1 + 0.2` gives 675539944105573/2251799813685243, not 3/10. The default bound still gives 3/10.
- `rationalToNumber` and `bigDecimalToNumber` return the nearest number. Values with more than 308 digits gave `NaN`, and
  `bigDecimalToNumber(bigDecimal(0.026352211086942662))` was off by one unit in the last place.

Smaller fixes:

- `isPrime` is false for `NaN`, `Infinity` and fractions.
- `totient(Infinity)`, and `gcd` of a non-finite and a non-zero number, throw; they never returned.
- `modOne(1)` is 0 and `modUnits(1)` is `[0]`.
- Dividing an empty interval gives an empty interval, two empty intervals are equal, and `ordInterval` sorts them first.
- `signum` of an interval covers only the signs it contains.
- `intervalMidpoint` of the entire line is 0 instead of `NaN`, and it no longer overflows for large bounds.
