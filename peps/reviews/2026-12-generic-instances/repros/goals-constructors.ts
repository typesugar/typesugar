// A long tag on a type constructor: its name is compared as a symbol, through the type function that the annotation needs.
/** @typeclass */ interface Functor<F> { readonly map: (fa: unknown, f: unknown) => F | undefined }
interface TypeFunction { readonly __kind__: unknown; readonly _: unknown }
class Real<T> { value!: T }
type Maybe<T> = T | null;
interface RealF extends TypeFunction { readonly _: Real<this["__kind__"]> }
interface RowF extends TypeFunction { readonly _: this["__kind__"][] }
interface MaybeF extends TypeFunction { readonly _: Maybe<this["__kind__"]> }
interface EitherF<E> extends TypeFunction { readonly _: Either<E, this["__kind__"]> }
interface Either<E, A> { left?: E; right?: A }
interface _RealTag { readonly _tag: "Real" }
interface Other<T> { value: T }
interface OtherF extends TypeFunction { readonly _: Other<this["__kind__"]> }
/** @impl Functor<Real> */ declare const byType: Functor<RealF>;
/** @impl Functor<Array> */ declare const byArray: Functor<RowF>;
/** @impl Functor<Maybe> */ declare const byAlias: Functor<MaybeF>;
/** @impl Functor<Either<string>> */ declare const byPart: Functor<EitherF<string>>;
/** @impl Functor<OtherF> */ declare const byName: Functor<OtherF>;
/** @impl Functor<Real> */ export declare const byText: Functor<_RealTag>; // TS9012: only the text "Real" links the two
/** @impl Functor<Real> */ export declare const byMistake: Functor<OtherF>; // TS9012
interface Goals {
  real: Functor<RealF>; // => byType
  row: Functor<RowF>; // => byArray
  maybe: Functor<MaybeF>; // => byAlias
  either: Functor<EitherF<string>>; // => byPart
  other: Functor<OtherF>; // => byName
}
