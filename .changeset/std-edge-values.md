---
"@typesugar/std": minor
---

These std functions return something else, or throw, where the old result was wrong:

- **Strings.** `words` and the case converters keep letters of every script: `titleCase("élan vital")` is
  `"Élan Vital"`, not `"Lan Vital"`. `isPalindrome` reads them too. `truncate` and `ellipsis` never exceed the length.
  `stripSuffix(s, "")` returns `s`. `toNumber("")` is undefined. `mask` no longer throws on a short string. `isUuid`
  accepts versions 6 to 8. `removeSurrounding` needs both ends without overlap. `squeeze` also joins repeated newlines.
  `fromBase64` keeps a leading U+FEFF.
- **Rounding.** `roundTo`, `ceilTo`, `floorTo` and `truncTo` round the number as printed: `ceilTo(1.1, 2)` is 1.1, not
  1.11, and `roundTo(1.005, 2)` is 1.01. `toCompact(999999)` is `"1.0M"`, and `toFileSize` moves to the next unit in the
  same way. `toDuration(-90000)` is `"-1m 30s"`.
- **Integers.** `isOdd` is false for `NaN` and fractions. `isqrt`, `isPerfectSquare`, `lcm`, `fromInteger` and
  `integralNumber.mod` are exact near `Number.MAX_SAFE_INTEGER`. `saturatingAdd` and `saturatingSub` hold at both ends.
  `factorial`, `fibonacci` and `divisors` throw for a non-integer, `toWords` beyond `Number.MAX_SAFE_INTEGER`, and
  `pow` for a fractional exponent.
- **Ranges.** With a fractional step, `toArray`, `size`, `contains` and `last` agree, and `(0).until(1).step(0.1)` has 10
  elements, not 11. `ordRange` sorts a `NaN` bound last.
- **Arrays and sets.** `take`, `drop`, `dropRight` and `splitAt` treat a negative count as 0. `transpose` keeps
  `undefined` cells. `eqArray` compares a hole as `undefined`. `powerSet` throws above 24 elements.
- **Objects.** `deepMerge`, `defaults`, `pick`, `setPath`, `diff`, `props` and `mapToObject` store a `"__proto__"` key as
  data; it used to replace the result's prototype. `deepEqual` accepts a prototype-less record as a plain object, and
  tells apart errors and URLs, which were all equal. `deepFreeze` reaches objects inside a frozen one. `size` and
  `isEmpty` count the entries of a `Map` or `Set`. `deepFreeze` skips typed arrays, and `MatchError` prints a value
  that has no prototype and can't be serialised; both threw.
- **Dates.** `eachDay` no longer loses a day where a clock change skips midnight. `formatRelative` says `1 hour ago`. An
  invalid date formats as `"Invalid Date"`, also from `formatISO`, which threw; `isWeekday` is false for it, and `ordDate`
  sorts it last. `showDate` and `debugDate` no longer throw for one. The start and end of a
  period are right in the years 0 to 99.
- **Promises.** `delay` and `timeout` with `Infinity` wait; they used to fire after 1 ms. `mapConcurrent` throws for a
  concurrency below 1 and starts nothing after a rejection. `retry` throws for a negative count. `lazy`, `memo` and
  `once` try again after a failure. An error made from a thrown value that isn't an `Error` has that value as its
  `cause`.
- **`FlatMap` and `ParCombine` for arrays** call back with the element alone, as the types say. `Array.prototype.map`
  also passed the index, so `flatMapArray.map(xs, parseInt)` was wrong.

Types: `readonly` arrays have the array methods, so a class that `implements ReadonlyArray` must have them too.
`average`, `median` and `product` need an array of numbers, `unzip` an array of pairs, `intercalate` and `transpose` an
array of arrays, and `zipObject` an array of keys. Narrow a union of array types, such as
`string[] | number[]`, before calling `unzip` or `zipObject`.
