/**
 * The benchmark's data types, with typesugar's own encoding: `Kind<F, A>` from
 * `@typesugar/type-system`, read from its source.
 */

import type {
  ArrayF,
  HigherKinded,
  Kind,
  TypeFunction,
} from "../../../../packages/type-system/src/hkt";
export type { ArrayF, HigherKinded, Kind };

export interface OptionF extends TypeFunction {
  readonly _: Option<this["__kind__"]>;
}

export interface EitherF<E> extends TypeFunction {
  readonly _: Either<E, this["__kind__"]>;
}

// Data types
export type Option<A> = { readonly _tag: "Some"; readonly value: A } | { readonly _tag: "None" };
export type Either<E, A> =
  | { readonly _tag: "Left"; readonly left: E }
  | { readonly _tag: "Right"; readonly right: A };

// Constructors
export const Some = <A>(value: A): Option<A> => ({ _tag: "Some", value });
export const None: Option<never> = { _tag: "None" };
export const Left = <E>(left: E): Either<E, never> => ({ _tag: "Left", left });
export const Right = <A>(right: A): Either<never, A> => ({ _tag: "Right", right });
