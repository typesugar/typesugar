---
"@typesugar/math": minor
---

**Breaking:** mixing two scales of `FixedDecimal` or two moduli of `Mod` no longer compiles, and several money and
fixed-decimal results change. Each number argument is now read as the decimal it prints as, and the exact result is
rounded once.

Now a type error:

- `fixedAdd(fixed(1, 2), fixed(1, 4))`, which returned 101.00. The same applies to every function that takes two
  `FixedDecimal` values, or one with its scale.
- `modAdd(mod(1, 7), mod(1, 11))`, which threw at run time.

Changed results:

| Call                                                                        | Before                     | After                                                                            |
| --------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------- |
| `moneyFromMajor(0.29, USD, "FLOOR")`                                        | 0.28                       | 0.29                                                                             |
| `fixed(1.1, 18)`                                                            | 1.100000000000000152       | 1.100000000000000000                                                             |
| `roundNumber(0.07, 2, "CEIL")`                                              | 0.08                       | 0.07                                                                             |
| `moneyScale(money(703310n, USD), 9.45, USD)`                                | 66462.79                   | 66462.80                                                                         |
| `moneyScale(money(300n, USD), 1 / 3, USD, "FLOOR")`                         | 1.00                       | 0.99; use `moneyDivide(m, 3, USD, "FLOOR")`                                      |
| `moneyPercentage(money(748900n, USD), 17.5, USD)`, and `moneyAddPercentage` | 1310.57                    | 1310.58                                                                          |
| `moneyConvert(money(604500n, USD), 69.035, USD, EUR)`                       | 417316.57                  | 417316.58                                                                        |
| `moneyDivide(money(2n ** 60n + 1n, USD), 1, USD)`                           | one cent less              | unchanged amount                                                                 |
| `fixedScale(fixed(100, 2), 0.0825, 2)`                                      | 8.00                       | 8.25                                                                             |
| `fixedIntegral(2).div` of 10.00 and 4.00                                    | 2.50                       | 2.00; for true division use `fixedDiv`                                           |
| `fixedIntegral(2).quot` of 10.00 and 3.00                                   | 0.03                       | 3.00                                                                             |
| `fixedIntegral(2).mod` of -10.00 and 3.00                                   | -1.00                      | 2.00; `rem` still gives -1.00                                                    |
| `fixedIntegral(2).toInteger` of 12.34                                       | 1234                       | 12                                                                               |
| `fixedNumeric(2).pow` of 0.30 to the -3                                     | 36.93                      | 37.04                                                                            |
| `moneyNumeric(USD).mul` of 0.15 and 0.99                                    | 0.14                       | 0.15                                                                             |
| `moneyNumeric(USD).div` of 2.00 by 3.00                                     | 0.66                       | 0.67                                                                             |
| `moneyNumeric(USD).signum` of -5.00                                         | -0.01                      | -1.00                                                                            |
| `moneyFormat` and `fixedFormat` of 90071992547409.93                        | 90,071,992,547,409.92      | 90,071,992,547,409.93                                                            |
| `numericInterval.pow` of [-1, 2] squared                                    | [-2, 4]                    | [0, 4]                                                                           |
| `numericInterval.pow` of 4 to the 0.5                                       | 4                          | an interval around 2                                                             |
| `numericRational.fromNumber(1e-7)`, and `unitToRational`                    | 0                          | 1/10000000                                                                       |
| `numericRational.fromNumber(0.1 + 0.2)`, and `unitToRational`               | 3/10                       | 675539944105573/2251799813685243; use `rationalFromNumber` to drop float noise   |
| `intervalPow(interval(-1, 4), 0.5)`                                         | from `NaN` to just above 2 | from 0 to just above 2                                                           |
| `numericComplex.pow` of 0 to the 0                                          | 0                          | 1                                                                                |
| `polyToString` of 1/3 x                                                     | `0.3333x`                  | `0.3333333333333333x`, or `(1/3)x` with `rationalToString` as the third argument |
| `polyEquals` over `Rational`                                                | equal within 1e-10         | equal only if exactly equal                                                      |
| `rationalRoots` of x² + x, and of x²                                        | `[0, -1]`, `[0, 0]`        | `[-1, 0]`, `[0]`                                                                 |

Now a `RangeError`:

- `money(12.5, USD)`, which gave 13 cents, while -12.5 gave -12
- `pow` with an exponent the type can't represent: a fraction for `FixedDecimal`, a range for `Interval`, a negative,
  fractional or non-constant exponent for a polynomial, and zero to a negative power for `Complex`
- `integralMod(n)` for a modulus that isn't prime, and its `mod` and `rem` with a zero divisor
- `rationalRoots` with a coefficient that isn't a safe integer, and `monomial` with a negative or fractional degree

Changed signatures: `fixedQuot(a, b, scale)`, `fixedIntegral(scale)`, `constant(c, N)` and `monomial(c, degree, N)`.
Removed: `fixedRescale` (use `fixedRound`) and the unused `FixedDecimalConfig` type.
