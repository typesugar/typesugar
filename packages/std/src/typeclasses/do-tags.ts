/**
 * The types that std's do-notation instances are declared for: `FlatMap<F>` and
 * `ParCombine<F>` take a type constructor, which TypeScript can't pass, so
 * `FlatMap<_ArrayTag>` stands for `FlatMap<Array>` (the `_BTag` convention of
 * `brandMatchesForType` in `@typesugar/macros`).
 *
 * They have a file of their own because `@impl` gives a type of the same file
 * a companion (`_ArrayTag.FlatMap`), and nothing would use these.
 *
 * @internal
 */

/** @internal Stands for `Array`. */
export interface _ArrayTag {
  readonly _tag: "Array";
}

/** @internal Stands for `Promise`. */
export interface _PromiseTag {
  readonly _tag: "Promise";
}

/** @internal Stands for `Iterable`. */
export interface _IterableTag {
  readonly _tag: "Iterable";
}

/** @internal Stands for `AsyncIterable`. */
export interface _AsyncIterableTag {
  readonly _tag: "AsyncIterable";
}
