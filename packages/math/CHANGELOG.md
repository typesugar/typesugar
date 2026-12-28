# @typesugar/math

## 0.4.0

### Minor Changes

- a823361: **"No instance found" says where one is.** TS9001 now names an instance that the file doesn't import, with the import as a fix: in another file of the project, or in another entry of the typeclass's package, such as `graph/links` for a typeclass of `graph`. In a generic function it says which parameter to add. It says when an `@impl` isn't a tag because it comes after other text on its line, with a fix. Where nothing says the type, as in `new HashSet()`, it asks for the type argument. It no longer suggests `@derive` for a typeclass that can't be derived.

  **More places where `implicit()` would throw are errors:**
  - TS9016: a default that no call can fill in, such as `{ S = implicit() }`. It is reported where the function is declared, so a library finds it before its users do. Before, each call was an error, and in another package none was.
  - TS9017: `undefined` passed for such a parameter. This was TS9999.
  - TS9018: the function used as a value of a type without the parameter, as in `const print: (n: number) => string = log`, for a `log(value, S = implicit())`, or `promise.then(print)`. This passed the check and threw when it was called. The fix is a function that calls it, `(n) => log(n)`, and `typesugar fix` writes it. For an argument, and for a variable or member that can change, it is only offered. A function inside another value is found too, as in `const api: Api = table`, and so is a class with such a constructor, as in `make(HashSet<number>)`. `[1, 2].map(print)`, where `map` passes an index for the instance, says this in place of TypeScript's TS2345.

  **fp's, math's and sql's functions that make an instance are found**, such as `getOptionEq` for an `Eq<Option<number>>`, `moneyOrd` and `Meta.array`. `List`'s have to be passed still: an empty list is `null`, which such an instance can't be for (TS9012).

  **math's `normedNumberArray` and effect's `effectOptionMonadError` are found too.** They had no tag.

### Patch Changes

- 716f13c: **A derive uses the instance in scope for a field that is a primitive, a literal, an enum, a brand, an array or a tuple.** With an `/** @impl */` `Eq<string>` that ignores case, `@derive(Eq)` on `{ name: string }` ignores case too, and so do the elements of a `string[]`. It used to write `a.name === b.name`, whatever was in scope. This goes for every typeclass:
  - **With a `Json<string>` of your own, a derived `Json` writes other JSON than before.** What an earlier version stored may not be read back.
  - The warning TS9054 names each type whose code changes. It goes in a later release, so don't skip this one when you upgrade.
  - An instance without a tag isn't used for these fields. Without a tagged one, the code is as before.
  - TS9053 warns when the instance came with an import made for something else. `typesugar fix` imports it by name.
  - TS9052 is the error for two instances that fit equally well. A derive used to say that there was none.
  - TS9109 warns when a type derives std's `Eq` and `Hash`, under whatever name the file imports them, and only its `Eq` uses an instance of yours.
  - **An instance has to stand above the first use that runs while the file loads.** With `caseless` below the type, `User.Eq` used at the top level throws "Cannot access 'caseless' before initialization", where it compared in place before. The help of TS9054 says so when the instance stands below the type.
  - `Ord`, `Hash` and `Show` now derive for a literal, a brand and an enum, and for a tuple with an instance of yours. `Ord` and `Show` also derive for arrays that they refused: `readonly string[]`, `(string | null)[]` and arrays of enums.

  These are refused, because the instance was wrong:
  - `@derive` on a type with a built-in underneath, such as `interface Tags extends Set<string>` (TS9106). `Eq` compared the sizes, and `Clone` gave `{}`. Make the set a field.
  - `@derive(Clone)`, `Debug` and `Json` on a generic type (TS9106), as `Eq` mostly was. Declare an instance for one use of it: `derived<Clone<Box<number>>>()`.
  - An `@impl` tag that names another type or typeclass than the constant has (TS9012). It may name a typeclass that the constant's own extends, such as `Eq<Money>` above an `Ord<Money>`.

  These worked, and are refused too. The message of each has the way out:
  - A union such as `Sku | Id` or `Sku | "none"`, with an instance of yours for only one part (TS9106): nothing tells the parts apart when the code runs. Declare an instance for the whole union.
  - A derived `Json` for a `string | number` field, with a `Json<string>` of yours in scope (TS9106). Declare a `Json<string | number>`.
  - A function that `Clone` has no instance for, wherever the derive meets it: in `derived<Clone<T>>()` (TS9107), in `summon<Clone<T>>()` (TS9001) and in a member of a union with `@derive(Clone)` (TS9106). The copy shared the function with the original, without a message. Only `@derive` on an interface or a class refused it. To share it, say so: `/** @impl */ const cloneRun: Clone<() => void> = { clone: (f) => f };`.
  - `/** @impl Money */` above a constant of type `Eq<Money>`, and a note of one word, such as `/** @impl caseless */` (TS9012). Write `/** @impl */`.
  - `/** @impl Eq<Money> */` above a constant whose type is only assignable, such as `Eq<Readonly<Money>>` or `Eq<{ cents: number }>` (TS9012). Correct the annotation.

  Also fixed:
  - A field whose instance has a name that the derived code uses itself, such as `const a`, is TS9106. The code called the wrong `a` and threw.
  - A derived `Eq` compares the holes of an array: `[, 1]` and `[0, 1]` were equal.
  - A derive or an `@impl` on a type in a function writes no `namespace` there, which `check --strict` refused.
  - `derived<…>()` writes an `/** @impl */` tag in the output and the `.d.ts`.
  - TS9013 warns when a build's `removeComments` drops the tags from its `.d.ts` files. Projects that install the package need them.

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [832779e]
- Updated dependencies [660dbac]
- Updated dependencies [296e9d4]
- Updated dependencies [1709379]
- Updated dependencies [43bbf0d]
- Updated dependencies [716f13c]
- Updated dependencies [7a99794]
- Updated dependencies [7a99794]
- Updated dependencies [b6373a1]
- Updated dependencies [3d59791]
- Updated dependencies [0d73ec4]
- Updated dependencies [8663db1]
- Updated dependencies [7a99794]
- Updated dependencies [4ecb6ed]
- Updated dependencies [5f68c3a]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [5648e7a]
- Updated dependencies [60f5ab2]
- Updated dependencies [827cc28]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [51a402e]
- Updated dependencies [3ec1d3f]
- Updated dependencies [ed0eab2]
- Updated dependencies [8017aff]
- Updated dependencies [8dd3279]
- Updated dependencies [b560516]
- Updated dependencies [93ecfd1]
- Updated dependencies [8bc6964]
- Updated dependencies [f34af40]
- Updated dependencies [c5d59a0]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [ba35b8b]
- Updated dependencies [0ec06cf]
- Updated dependencies [480a070]
- Updated dependencies [916080b]
- Updated dependencies [1efecb3]
- Updated dependencies [e5761c2]
- Updated dependencies [c4cedd3]
- Updated dependencies [8b0ab20]
- Updated dependencies [7a99794]
- Updated dependencies [0adc945]
- Updated dependencies [ab0188c]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [077a996]
- Updated dependencies [8e7c413]
- Updated dependencies [d6bb5ef]
- Updated dependencies [adb476f]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [76c64d3]
- Updated dependencies [7a99794]
- Updated dependencies [be44101]
- Updated dependencies [af4d59a]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [768654d]
- Updated dependencies [6de3d71]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0
  - @typesugar/macros@0.6.0
  - @typesugar/std@0.6.0
  - @typesugar/units@0.3.1

## 0.3.0

### Minor Changes

- 97fdf11: **Breaking:** mixing two scales of `FixedDecimal` or two moduli of `Mod` no longer compiles, and several money and
  fixed-decimal results change. Each number argument is now read as the decimal it prints as, and the exact result is
  rounded once. `numberToFixed` and `numberToMoney` change with them.

  Now a type error:
  - `fixedAdd(fixed(1, 2), fixed(1, 4))`, which returned 101.00. The same applies to every function that takes two
    `FixedDecimal` values, or one with its scale.
  - `modAdd(mod(1, 7), mod(1, 11))`, which threw at run time. So is a second operand typed `Mod<number>` when the first is
    `Mod<7>`.

  The check needs scales known at compile time: two values of type `FixedDecimal<number>` still mix. A `FixedDecimal<2>` with
  a scale typed `number` is an error too, so give both the same type.

  Changed results:

  | Call                                                                                                                   | Before                     | After                                                                            |
  | ---------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------- |
  | `moneyFromMajor(0.29, USD, "FLOOR")`                                                                                   | 0.28                       | 0.29                                                                             |
  | `moneyFromMajor(617.795, USD)`                                                                                         | 617.79                     | 617.80                                                                           |
  | `fixed(34.495, 2)`                                                                                                     | 34.49                      | 34.50                                                                            |
  | `fixed(1.1, 18)`                                                                                                       | 1.100000000000000152       | 1.100000000000000000                                                             |
  | `roundNumber(0.07, 2, "CEIL")`                                                                                         | 0.08                       | 0.07                                                                             |
  | `roundNumber(8.425, 2)`                                                                                                | 8.43                       | 8.42                                                                             |
  | `roundNumber(66.115, 2, "HALF_UP")`                                                                                    | 66.11                      | 66.12                                                                            |
  | `roundNumber(-0.001, 2)`                                                                                               | -0                         | 0                                                                                |
  | `moneyScale(money(703310n, USD), 9.45, USD)`                                                                           | 66462.79                   | 66462.80                                                                         |
  | `moneyScale(money(300n, USD), 1 / 3, USD, "FLOOR")`                                                                    | 1.00                       | 0.99; use `moneyDivide(m, 3, USD, "FLOOR")`                                      |
  | `moneyPercentage(money(748900n, USD), 17.5, USD)`, and `moneyAddPercentage`                                            | 1310.57                    | 1310.58                                                                          |
  | `moneyConvert(money(604500n, USD), 69.035, USD, EUR)`                                                                  | 417316.57                  | 417316.58                                                                        |
  | `moneyDivide(money(2n ** 60n + 1n, USD), 1, USD)`                                                                      | one cent less              | unchanged amount                                                                 |
  | `moneyDivide(money(323n, USD), 1.36, USD)`                                                                             | 2.37                       | 2.38                                                                             |
  | `moneyDivide(money(85n, USD), 0.34, USD, "FLOOR")`                                                                     | 2.49                       | 2.50                                                                             |
  | `fixedScale(fixed(100, 2), 0.0825, 2)`                                                                                 | 8.00                       | 8.25                                                                             |
  | `fixedIntegral(2).div` of 10.00 and 4.00                                                                               | 2.50                       | 2.00; for true division use `fixedDiv`                                           |
  | `fixedIntegral(2).quot` of 10.00 and 3.00                                                                              | 0.03                       | 3.00                                                                             |
  | `fixedIntegral(2).mod` of -10.00 and 3.00                                                                              | -1.00                      | 2.00; `rem` still gives -1.00                                                    |
  | `fixedIntegral(2).divMod` of -10.00 and 3.00                                                                           | -0.03 and -1.00            | -4.00 and 2.00                                                                   |
  | `fixedIntegral(2).toInteger` of 12.34                                                                                  | 1234                       | 12                                                                               |
  | `fixedNumeric(2).pow` of 0.30 to the -3                                                                                | 36.93                      | 37.04                                                                            |
  | `fixedNumeric(4).pow` of 1.0001 to the 100000                                                                          | 20380.2552                 | 22015.4560                                                                       |
  | `moneyNumeric(USD).mul` of 0.15 and 0.99                                                                               | 0.14                       | 0.15                                                                             |
  | `moneyNumeric(USD).div` of 2.00 by 3.00                                                                                | 0.66                       | 0.67                                                                             |
  | `moneyNumeric(USD).signum` of -5.00                                                                                    | -0.01                      | -1.00                                                                            |
  | `moneyFormat` and `fixedFormat` of 90071992547409.93                                                                   | 90,071,992,547,409.92      | 90,071,992,547,409.93                                                            |
  | `numericInterval.pow` of [-1, 2] squared                                                                               | [-2, 4]                    | [0, 4]                                                                           |
  | `numericInterval.pow` of [-1, 2] cubed                                                                                 | [-4, 8]                    | [-1, 8]                                                                          |
  | `numericInterval.pow` of 4 to the 0.5                                                                                  | 4                          | an interval around 2                                                             |
  | `numericInterval.pow` with an empty exponent                                                                           | the base                   | empty                                                                            |
  | `numericRational.fromNumber(1e-7)`, and `unitToRational`                                                               | 0                          | 1/10000000                                                                       |
  | `numericRational.fromNumber(0.1 + 0.2)`, and `unitToRational`                                                          | 3/10                       | 675539944105573/2251799813685243; use `rationalFromNumber` to drop float noise   |
  | `intervalPow(interval(-1, 4), 0.5)`                                                                                    | from `NaN` to just above 2 | from 0 to just above 2                                                           |
  | `numericComplex.pow` of 0 to the 0                                                                                     | 0                          | 1                                                                                |
  | `polyToString` of 1/3 x                                                                                                | `0.3333x`                  | `0.3333333333333333x`, or `(1/3)x` with `rationalToString` as the third argument |
  | `polyToString` of -2.5x + 1.5                                                                                          | `-2.5000x + 1.5000`        | `-2.5x + 1.5`                                                                    |
  | `polyToString` of 1e-12x + 1                                                                                           | `1`                        | `1e-12x + 1`                                                                     |
  | `polyEquals` over `Rational`, `BigDecimal`, `Complex` or `Interval`                                                    | equal within 1e-10         | equal only if exactly equal; `Complex` coefficients 0.1 + 0.2 and 0.3 differ     |
  | `polyEquals` of polynomials that differ in trailing zeros                                                              | `false`                    | `true`                                                                           |
  | `degree(constant(c, N))` for a zero that is not a `number` or `bigint`, and `fromNumber(0)` of its polynomial instance | 0                          | -1                                                                               |
  | `polynomial([bigDecimal("1"), bigDecimal("0.00")], numericBigDecimal)`                                                 | 2 coefficients             | 1 coefficient                                                                    |
  | `rationalRoots` of x² + x, and of x²                                                                                   | `[0, -1]`, `[0, 0]`        | `[-1, 0]`, `[0]`                                                                 |

  Now a `RangeError`:
  - `money(12.5, USD)`, which gave 13 cents, while -12.5 gave -12
  - `pow` with an exponent the type can't represent: a fraction for `FixedDecimal`, a range for `Interval`, a negative,
    fractional or non-constant exponent for a polynomial, and zero to a negative or imaginary power for
    `Complex`
  - `moneyDivide(m, Infinity, USD)`, which gave 0
  - `roundNumber` with a fractional number of places
  - `integralMod(n)` for a modulus that isn't prime, and its `mod` and `rem` with a zero divisor
  - `rationalRoots` with a coefficient that isn't a safe integer, and `monomial` with a negative or fractional degree

  Changed signatures: `fixedQuot(a, b, scale)`, `fixedIntegral(scale)`, `constant(c, N)` and `monomial(c, degree, N)`.
  Removed: `fixedRescale` (use `fixedRound`) and the unused `FixedDecimalConfig` type.

  `fixedNumeric(n).pow` now builds the exact power before rounding, so an exponent in the millions is slow and can throw.

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

- 6687055: `<`, `>`, `<=` and `>=` on two units now compare their SI values. They compared the printed text, so `meters(10) < meters(9)` was true. `Number(unit)` and `+unit`, which were `NaN`, also give the SI value. The new `.in(unit)` returns a quantity as a number: `meters(1500).in(kilometers)` is `1.5`. `pounds` uses the exact 0.45359237 kg (it was 0.453592), and a temperature made with `celsius` or `fahrenheit` prints without float noise. `.to(fahrenheit)` is slightly more exact. A unit of your own with an offset prints its digits exactly too. The `units` macro no longer reports an error when a local variable has a unit constructor's name. `@typesugar/math` re-exports these units, so the changes apply there too.
- 6711327: **Breaking:** `.to(unit)` no longer changes `.value`. It returns the same quantity, printed in the new unit, so `meters(1000).to(kilometers).add(meters(1))` is `1.001 km` (it was `2 km`). Replace `.to(kilometers).value` with `.in(kilometers)`. A quantity converted to a unit other than the SI one prints at most 15 significant digits. `@typesugar/math` re-exports `Unit`, `units` and the constructors, so this applies there too; import `dimensionless` from `@typesugar/units`.

  `equals` ignores one part in 10¹² by default instead of a fixed `1e-10` SI units, and its tolerance is a quantity: `a.equals(b, millimeters(1))`, not `a.equals(b, 0.001)`. Only zero equals zero by default, so pass a tolerance when you compare a difference with zero. Two infinities of the same sign are equal. ``units`42` `` expands to the new `dimensionless(42)`, a `Unit`, instead of the number `42`. `assertSameDimensions` is removed; it returned `true` for any two units.

### Patch Changes

- 62c43e6: Conversions between the exact types and `number` no longer lose values:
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

- Updated dependencies [212dc86]
- Updated dependencies [910025f]
- Updated dependencies [38e7db0]
- Updated dependencies [a5e2ce7]
- Updated dependencies [1bac2a0]
- Updated dependencies [7a13f4a]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [efab3ab]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [8d098ba]
- Updated dependencies [50b73b0]
- Updated dependencies [7112bd6]
- Updated dependencies [e3736dc]
- Updated dependencies [1da235f]
- Updated dependencies [72b0ff3]
- Updated dependencies [0376a39]
- Updated dependencies [6aab7a2]
- Updated dependencies [a2919d8]
- Updated dependencies [4c79686]
- Updated dependencies [b52438e]
- Updated dependencies [d4200c6]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [96ae2ca]
- Updated dependencies [d79ab1c]
- Updated dependencies [c31f745]
- Updated dependencies [8392a4d]
- Updated dependencies [5b7624b]
- Updated dependencies [f558a03]
- Updated dependencies [9259ad5]
- Updated dependencies [0881a6e]
- Updated dependencies [79b923d]
- Updated dependencies [1170b92]
- Updated dependencies [dcba9d5]
- Updated dependencies [95f305d]
- Updated dependencies [fbebeac]
- Updated dependencies [ff6697f]
- Updated dependencies [786af6e]
- Updated dependencies [981455c]
- Updated dependencies [67f2aa3]
- Updated dependencies [f19f2bb]
- Updated dependencies [8083918]
- Updated dependencies [c79e079]
- Updated dependencies [b3bc52c]
- Updated dependencies [7d66167]
- Updated dependencies [832ce5c]
- Updated dependencies [fa0552e]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
- Updated dependencies [2d8a801]
- Updated dependencies [0286567]
- Updated dependencies [733ea6b]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [708df1f]
- Updated dependencies [d9e3ab6]
- Updated dependencies [8c915c3]
- Updated dependencies [8144ed6]
- Updated dependencies [2ce1845]
- Updated dependencies [890c909]
- Updated dependencies [9053698]
- Updated dependencies [8c8a3b6]
- Updated dependencies [6687055]
- Updated dependencies [6711327]
- Updated dependencies [bccf1db]
- Updated dependencies [ac73e75]
  - @typesugar/macros@0.5.0
  - @typesugar/std@0.5.0
  - @typesugar/core@0.5.0
  - @typesugar/units@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [1a0ade0]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/macros@0.4.0
  - @typesugar/std@0.4.0
  - @typesugar/units@0.2.1

## 0.2.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [b722c99]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [7b0d998]
- Updated dependencies [11bee67]
- Updated dependencies [b2d8aa4]
  - @typesugar/core@0.3.0
  - @typesugar/macros@0.3.0
  - @typesugar/std@0.3.0
  - @typesugar/units@0.2.0

## 0.1.2

### Patch Changes

- ab72bde: PEP-058 Wave 1: declare `engines.node >=20` on all published packages and enable npm provenance attestations in the release pipeline.
- 93ea406: PEP-060 item 1: support TypeScript 6, reject TypeScript 7 with one clear error
  - **Peer range is now `typescript >=5.9.0 <7.0.0`** on every package (was
    `>=5.0.0 <6.0.0`). TypeScript 6.0.x still has the JavaScript compiler API typesugar
    is built on; TypeScript 7 (`typescript@latest` since 7.0) does not. The floor
    moved up from 5.0 because older releases were measured to break: before 5.5,
    Node's ESM loader sees none of TypeScript's named exports, so the CLI and the
    Vite plugin crash on their first `ts.*` access (5.0–5.3 also lack
    `checker.isTypeAssignableTo` and other APIs typesugar calls); 5.5–5.8 lack
    `checker.getNonPrimitiveType()`, so `@impl X<object>` instances never resolve.
    5.9.3 and 6.0.3 build, type-check and pass the core, transformer-core, macros,
    transformer, std and fp suites. The `library` and `macro-plugin` templates that
    `typesugar create` copies peer the same range, and all three templates now
    install `typescript ^5.9.3`.
  - **`typescript` is now an optional peer** of the packages whose runtime `.` entry
    never loads it: codec, collections, contracts, erased, fp, fusion, mapper, parser,
    strings, testing, units, validate and the `typesugar` umbrella. Their `./macros`
    entries still need TypeScript at build time. `check:runtime-purity` now fails if a
    package with an optional peer loads `typescript` from its `.` entry, directly or
    through a dependency.
  - **TypeScript version guard.** `@typesugar/core` exports `assertSupportedTypeScript`,
    `getUnsupportedTypeScriptReason`, `UnsupportedTypeScriptError`,
    `SUPPORTED_TYPESCRIPT_RANGE` and `TYPESCRIPT_SUPPORT_URL`. `@typesugar/macros` runs
    it first thing at load, and the transformer (pipeline, ts-patch factory, and the
    language-service plugin, which checks tsserver's own TypeScript), `transformCode`,
    unplugin, the LSP server and the ESLint processors call it before their first
    compiler-API access. On TypeScript 7 they all stop with
    `[typesugar] TypeScript 7.0.2 is not supported: TypeScript 7 removed the JavaScript
compiler API that typesugar's transformer needs. Install typescript@6 (or 5.9+) as a
devDependency for typesugar (npm i -D typescript@6); see
https://typesugar.org/getting-started/troubleshooting#typescript-7` instead of an
    opaque `Cannot read properties of undefined (reading 'ES2022')`. TypeScript older
    than 5.9, or a module missing `ts.factory` / `ts.createProgram`, is rejected the
    same way.

- Updated dependencies [e92220f]
- Updated dependencies [f086b8b]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [9bcb9d8]
- Updated dependencies [0e0fe90]
- Updated dependencies [f8dcade]
- Updated dependencies [3400d8c]
- Updated dependencies [fae35e9]
- Updated dependencies [f3c8949]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [a7158b3]
- Updated dependencies [c5ebf64]
- Updated dependencies [ec2188f]
- Updated dependencies [2ec1797]
- Updated dependencies [d79d995]
- Updated dependencies [81f31db]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [34850dc]
- Updated dependencies [291dc90]
- Updated dependencies [5f9af12]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [7d84596]
- Updated dependencies [592d66b]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [eb77b03]
- Updated dependencies [810833a]
- Updated dependencies [c60519f]
- Updated dependencies [4ca9f31]
- Updated dependencies [0435dc6]
- Updated dependencies [95602ac]
- Updated dependencies [413f98f]
- Updated dependencies [bec2d2b]
- Updated dependencies [fbf4ef1]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [75f1968]
- Updated dependencies [e016c8d]
- Updated dependencies [c9a1e3e]
- Updated dependencies [624d80a]
- Updated dependencies [810c4d8]
- Updated dependencies [e0ba26b]
- Updated dependencies [4b0d84d]
- Updated dependencies [76af80e]
- Updated dependencies [977888e]
- Updated dependencies [ac891d1]
- Updated dependencies [c7fb29f]
- Updated dependencies [508c7d3]
- Updated dependencies [283fe78]
- Updated dependencies [eb6e5a8]
- Updated dependencies [6659c44]
- Updated dependencies [f4ffc81]
- Updated dependencies [0780883]
- Updated dependencies [f6e9683]
- Updated dependencies [0079f40]
- Updated dependencies [f66c14f]
- Updated dependencies [b893cb6]
- Updated dependencies [4e1787c]
- Updated dependencies [f7e2283]
- Updated dependencies [2f7a375]
- Updated dependencies [945648a]
- Updated dependencies [914817e]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [718090c]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [2376483]
- Updated dependencies [5d3d92a]
- Updated dependencies [05dbbcb]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [dade880]
- Updated dependencies [d0392e0]
- Updated dependencies [babbb30]
- Updated dependencies [a591082]
- Updated dependencies [ffd9d40]
- Updated dependencies [2b2fda8]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [563e46b]
- Updated dependencies [57d76a1]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [2fb4b62]
- Updated dependencies [93ea406]
- Updated dependencies [e0694af]
- Updated dependencies [c3ad41c]
- Updated dependencies [3e05585]
- Updated dependencies [95b6631]
- Updated dependencies [f471698]
- Updated dependencies [5da6803]
- Updated dependencies [331ff21]
- Updated dependencies [51a72ca]
- Updated dependencies [616d213]
- Updated dependencies [dca9c00]
- Updated dependencies [e064ef7]
- Updated dependencies [cf7c08b]
- Updated dependencies [d7b3911]
- Updated dependencies [e40c7e3]
- Updated dependencies [2f1744b]
- Updated dependencies [0c9202a]
- Updated dependencies [5cc34d9]
- Updated dependencies [8204470]
- Updated dependencies [c1e797e]
- Updated dependencies [6edd688]
- Updated dependencies [615d4c1]
  - @typesugar/core@0.2.0
  - @typesugar/macros@0.2.0
  - @typesugar/std@0.2.0
  - @typesugar/units@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/macros@0.1.1
  - @typesugar/std@0.1.1
  - @typesugar/units@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/macros@0.1.1-rc.0
  - @typesugar/std@0.1.1-rc.0
  - @typesugar/units@0.1.1-rc.0
