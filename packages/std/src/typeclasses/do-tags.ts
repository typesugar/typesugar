/**
 * The types that std's do-notation instances are declared for: `FlatMap<F>` and
 * `ParCombine<F>` take a type constructor, which TypeScript can't pass, so
 * `FlatMap<_ArrayTag>` stands for `FlatMap<Array>` (the `_BTag` convention of
 * `brandMatchesForType` in `@typesugar/macros`). They are type functions, so the lookup compares
 * the declaration of `Array` with that of a bind's type: a class that is only called so has another.
 *
 * They have a file of their own because `@impl` gives a type of the same file
 * a companion (`_ArrayTag.FlatMap`), and nothing would use these.
 *
 * @internal
 */

/** @internal Stands for `Array`. */
export interface _ArrayTag {
  readonly __kind__: unknown;
  readonly _: Array<this["__kind__"]>;
}

/** @internal Stands for `Promise`. */
export interface _PromiseTag {
  readonly __kind__: unknown;
  readonly _: Promise<this["__kind__"]>;
}

/** @internal Stands for `Iterable`. */
export interface _IterableTag {
  readonly __kind__: unknown;
  readonly _: Iterable<this["__kind__"]>;
}

/** @internal Stands for `AsyncIterable`. */
export interface _AsyncIterableTag {
  readonly __kind__: unknown;
  readonly _: AsyncIterable<this["__kind__"]>;
}
