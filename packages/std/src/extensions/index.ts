/**
 * Extension Methods for Standard Types
 *
 * Every export whose first parameter accepts a receiver can be called as a
 * method on it in a file that imports it (the import is what enables the
 * method syntax; the modules' "use extension" directive only documents the
 * intent). Just import the functions you need:
 *
 *   import { clamp, isEven } from "@typesugar/std";
 *
 *   (-5).abs();           // → Math.abs(-5) → 5
 *   n.clamp(0, 100);      // → clamp(n, 0, 100)
 *   n.isEven();           // → isEven(n)
 *   arr.head();           // → head(arr)
 *   s.capitalize();       // → capitalize(s)
 *
 * Global augmentations are imported below so that extension methods
 * type-check on built-in types (Number, String, Array, etc.) without
 * TS2339 errors. The transformer rewrites these calls to function calls.
 *
 * Legacy: NumberExt, StringExt, etc. namespaces are still exported; import one
 * with a JSDoc `@extension` tag to use its members as methods (PEP-064).
 */

// Global type augmentations for built-in interfaces (PEP-012 Wave 8)
import "./global-augmentations";

// Legacy extension namespace objects (deprecated, use direct imports instead)
//
export { NumberExt } from "./number";
export { StringExt } from "./string";
export { ArrayExt } from "./array";
export { ObjectExt } from "./object";
export { BooleanExt } from "./boolean";
export { DateExt } from "./date";
export { MapExt, SetExt } from "./map";
export { PromiseExt } from "./promise";
export { FunctionExt } from "./function";

// Re-export all from modules without conflicting names
export * from "./number";
export * from "./date";
export * from "./promise";
export * from "./function";

// Every method that global-augmentations.ts declares is exported under its own
// name: the transformer pairs `xs.take(2)` with an import named `take`.
// augmentation-consistency.test.ts checks this. Names that two types share
// (`last`, `toInt`) are the dispatching functions at the end of this file.

// String methods
export {
  capitalize,
  uncapitalize,
  titleCase,
  swapCase,
  camelCase,
  pascalCase,
  snakeCase,
  kebabCase,
  constantCase,
  dotCase,
  pathCase,
  sentenceCase,
  words,
  lines,
  chars,
  graphemes,
  trimIndent,
  stripMargin,
  stripPrefix,
  stripSuffix,
  removeSurrounding,
  squeeze,
  collapseWhitespace,
  center,
  padLeft,
  padRight,
  zfill,
  truncate,
  truncateWords,
  ellipsis,
  substringBefore,
  substringAfter,
  substringBeforeLast,
  substringAfterLast,
  between,
  scan,
  count,
  reverse,
  insert,
  remove,
  wrap,
  unwrap,
  indent,
  dedent,
  mask,
  isBlank,
  isNotBlank,
  isAlpha,
  isAlphaNumeric,
  isDigit,
  isLowerCase,
  isUpperCase,
  isAscii,
  isPalindrome,
  isEmail,
  isUrl,
  isJson,
  isUuid,
  isHex,
  toSlug,
  toNumber,
  toFloat,
  toBoolean,
  toCharCodes,
  escapeHtml,
  unescapeHtml,
  escapeRegex,
  toBase64,
  fromBase64,
  toInt as parseIntSafe,
} from "./string";

// Boolean methods
export {
  toSign,
  toYesNo,
  toOnOff,
  thenSome,
  andThen,
  elseSome,
  fold,
  toggle,
  and,
  or,
  xor,
  nand,
  nor,
  implies,
  guard,
  expect,
  compareTo,
  toInt as boolToInt,
} from "./boolean";

// Array methods
export {
  head,
  tail,
  init,
  headOrThrow,
  lastOrThrow,
  nth,
  take,
  drop,
  takeRight,
  dropRight,
  takeWhile,
  dropWhile,
  splitAt,
  span,
  groupBy,
  keyBy,
  countBy,
  chunk,
  sliding,
  partition,
  zip,
  zip3,
  zipWith,
  zipWithIndex,
  zipWithNext,
  unzip,
  unique,
  uniqueBy,
  duplicates,
  frequencies,
  difference,
  intersection,
  union,
  symmetricDifference,
  isSubsetOf,
  isSupersetOf,
  foldRight,
  scanLeft,
  scanRight,
  sumBy,
  minBy,
  maxBy,
  average,
  median,
  product,
  sortBy,
  sortByDesc,
  intersperse,
  intercalate,
  compact,
  flatten,
  flattenDeep,
  rotate,
  transpose,
  interleave,
  shuffle,
  sample,
  sampleN,
  none,
  isPrefixOf,
  isSuffixOf,
  isSorted,
  tails,
  inits,
  mkString,
  associate,
  toMap,
  toSet,
  zipObject,
  groupBy as arrayGroupBy,
  toMap as arrayToMap,
} from "./array";

// Object utilities
export {
  pick,
  omit,
  deepMerge,
  mapKeys,
  mapValues,
  invert,
  defaults,
  toMap as objectToMap,
} from "./object";

import { last as arrayLast } from "./array";
import { toInt as booleanToInt } from "./boolean";
import { last as rangeLast } from "./range";
import { toInt as stringToInt } from "./string";
import type { Range } from "../data/range";

// Map methods, and Set functions (Set is not augmented)
export {
  getOrDefault,
  getOrPut,
  mapMapValues,
  mapMapKeys,
  filterMap,
  filterMapKeys,
  filterMapValues,
  mergeMap,
  mapUnion,
  mapIntersection,
  mapDifference,
  invertMap,
  groupMapBy,
  mapToPairs,
  mapFold,
  setUnion,
  setIntersection,
  setDifference,
} from "./map";

// Range utilities
// Note: `to` and `until` come from "./number" via `export * from "./number"`.
// Range methods are exported under their METHOD names, because the extension
// resolver pairs `r.size()` with an imported `size` (docs review 2026-10:
// `(1).to(10).size()` etc. type-checked but threw at runtime). None of these
// names is exported by anything else at the root except `last` (Array), which
// dispatches below.
export {
  step,
  reversed,
  toArray,
  iterator,
  first,
  contains,
  size,
  isEmpty,
  forEach,
  map,
  filter,
  reduce,
} from "./range";

/**
 * Last element of an array, or of a {@link Range} (`arr.last()` /
 * `(1).to(10).last()`). Undefined when empty.
 */
export function last<A>(arr: readonly A[]): A | undefined;
export function last(r: Range): number | undefined;
export function last<A>(x: readonly A[] | Range): A | number | undefined {
  return Array.isArray(x) ? arrayLast(x as readonly A[]) : rangeLast(x as Range);
}

/**
 * `true.toInt()` is 1 and `false.toInt()` is 0. `"42".toInt(radix?)` parses an
 * integer, and is undefined when the string doesn't start with one.
 */
export function toInt(b: boolean): 0 | 1;
export function toInt(s: string, radix?: number): number | undefined;
export function toInt(x: boolean | string, radix?: number): number | undefined {
  return typeof x === "boolean" ? booleanToInt(x) : stringToInt(x, radix);
}
