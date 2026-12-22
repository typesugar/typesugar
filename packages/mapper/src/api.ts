/** The element type of an array: mutable, readonly or tuple. */
type ElementOf<T> = T extends readonly unknown[] ? T[number] : never;

/**
 * What target field `K` is read from. A field the source doesn't have is mapped by `rename`, whose
 * value isn't part of the type: `any` here, and the macro checks the fields.
 */
type SourceOf<From, K> = K extends keyof From ? NonNullable<From[K]> : any;

/** The optional fields of `T`: the only ones a value of type `T` can lack. */
type OptionalKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? K : never }[keyof T];

/**
 * Config for array-valued fields: the target field name, and the rules for its elements.
 *
 * @example
 * ```ts
 * interface Source { items: { id: number }[] }
 * interface Target { items: { itemId: number }[] }
 * const target = transformInto<Source, Target>(source, {
 *   collections: { items: { rename: { itemId: "id" } } },
 * });
 * ```
 */
export type CollectionConfig<From, To> = {
  [K in keyof To]?: [SourceOf<From, K>, NonNullable<To[K]>] extends [
    readonly unknown[],
    readonly unknown[],
  ]
    ? TransformConfig<
        NonNullable<ElementOf<SourceOf<From, K>>>,
        NonNullable<ElementOf<NonNullable<To[K]>>>
      >
    : never;
};

/**
 * Config for object-valued fields: the target field name, and the rules for that object. Arrays go
 * in `collections`.
 */
export type NestedTransformConfig<From, To> = {
  [K in keyof To]?: NonNullable<To[K]> extends readonly unknown[]
    ? never
    : NonNullable<To[K]> extends object
      ? TransformConfig<SourceOf<From, K>, NonNullable<To[K]>>
      : never;
};

/**
 * Mapping rules for `transformInto` / `transformArrayInto`.
 *
 * The macro reads this config at compile time, so it must be written as an
 * inline object literal in the call. A config held in a variable, spread in,
 * or built dynamically is reported as an error rather than silently ignored.
 */
export interface TransformConfig<From, To> {
  /**
   * Rename fields from the source to the target.
   * Key: the target field name.
   * Value: the source field name.
   */
  rename?: { [K in keyof To]?: keyof From };

  /**
   * Compute target fields dynamically using a function.
   * Key: the target field name.
   * Value: a function that takes the source object and returns the target field value.
   */
  compute?: { [K in keyof To]?: (src: From) => To[K] };

  /**
   * Provide constant values for target fields. For an array, an expression is evaluated once, not
   * once per element.
   * Key: the target field name.
   * Value: the constant value.
   */
  const?: { [K in keyof To]?: To[K] };

  /**
   * `target`: optional target fields to leave out of the result. `source` has no effect.
   */
  ignore?: {
    source?: readonly (keyof From)[];
    target?: readonly OptionalKeys<To>[];
  };

  /**
   * Nested transformation configs for object-valued target fields.
   * Key: target field name (must be an object type in To, not an array).
   * Value: config for transforming the source's corresponding nested value.
   *
   * @experimental
   *
   * @example
   * ```ts
   * interface Source { address: { city: string; zip: string } }
   * interface Target { address: { location: string } }
   * const config: TransformConfig<Source, Target> = {
   *   nested: {
   *     address: { rename: { location: "city" } }
   *   }
   * };
   * ```
   */
  nested?: NestedTransformConfig<From, To>;

  /**
   * Dot-notation renames for nested fields.
   * Key: target path (e.g. "address.location").
   * Value: source path (e.g. "address.city").
   * The macro checks both paths. A source path through an optional or nullable object gives
   * `undefined` when that object is absent, so the target field must accept `undefined`.
   *
   * @experimental
   *
   * @example
   * ```ts
   * interface Source { address: { city: string; zip: string } }
   * interface Target { address: { location: string } }
   * const config: TransformConfig<Source, Target> = {
   *   renamePaths: { "address.location": "address.city" }
   * };
   * ```
   */
  renamePaths?: Record<string, string>;

  /**
   * Config for array-valued fields. Maps each array field name to the
   * TransformConfig for transforming its elements.
   *
   * @experimental
   *
   * @example
   * ```ts
   * interface Source { items: { id: number; name: string }[] }
   * interface Target { items: { itemId: number; name: string }[] }
   * const config: TransformConfig<Source, Target> = {
   *   collections: { items: { rename: { itemId: "id" } } }
   * };
   * ```
   */
  collections?: CollectionConfig<From, To>;
}

/**
 * Transforms an object of type `From` into an object of type `To` at compile time.
 *
 * This function is evaluated by the typesugar transformer and replaced with a direct
 * object literal, resulting in zero runtime overhead.
 *
 * @param source The source object to transform.
 * @param config Optional configuration for renaming, computing, and providing constants.
 * @returns The transformed object.
 */
export function transformInto<From, To>(
  source: From,
  config?: TransformConfig<From, NonNullable<To>>
): To {
  throw new Error(
    "transformInto() was called at runtime. " +
      "This indicates the typesugar transformer is not configured correctly. " +
      "Please ensure your build tool is configured to use the typesugar transformer."
  );
}

/**
 * Transforms an array of type `From` into an array of type `To` at compile time.
 *
 * Maps each element using the same rules as transformInto. This function is evaluated
 * by the typesugar transformer and replaced with a map expression.
 *
 * @param items The source array to transform.
 * @param config Optional configuration for renaming, computing, and providing constants.
 * @returns The transformed array.
 */
export function transformArrayInto<From, To>(
  items: readonly From[],
  config?: TransformConfig<NonNullable<From>, NonNullable<To>>
): To[] {
  throw new Error(
    "transformArrayInto() was called at runtime. " +
      "This indicates the typesugar transformer is not configured correctly. " +
      "Please ensure your build tool is configured to use the typesugar transformer."
  );
}
