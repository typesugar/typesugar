---
"@typesugar/math": patch
---

Conversions between the exact types and `number` no longer lose values:

- `rationalFromNumber(x, max)` returns the closest fraction within the bound when none converts back to `x`.
  `rationalFromNumber(1e-16, 10n ** 20n)` gave 0; it now gives 1/10000000000000000.
- `rationalToNumber` and `bigDecimalToNumber` return the nearest number. Values with more than 308 digits gave `NaN`, and
  `bigDecimalToNumber(bigDecimal(0.026352211086942662))` was off by one unit in the last place.

Smaller fixes:

- `isPrime` is false for `NaN`, `Infinity` and fractions.
- `gcd` with a non-finite argument and `totient(Infinity)` throw; they never returned.
- `modOne(1)` is 0 and `modUnits(1)` is `[0]`.
- Dividing an empty interval gives an empty interval, two empty intervals are equal, and `ordInterval` sorts them first.
- `signum` of an interval covers only the signs it contains.
- `intervalMidpoint` of the entire line is 0 instead of `NaN`, and it no longer overflows for large bounds.
