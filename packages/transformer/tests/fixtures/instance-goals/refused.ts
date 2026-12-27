// Declarations that can't be instances. Each marked line prints TS9012.
import type { Eq } from "@typesugar/std";
interface Box<T> { value: T }
interface Row<K, V> { k: K; v: V }
/** @impl Eq<A> */ export declare function eqAny<A>(): Eq<A>; // TS9012
/** @impl Eq<A> */ export declare function eqReverse<A>(E: Eq<A>): Eq<A>; // TS9012
/** @impl Eq<Box<A>> */ export declare function eqBoxBy<A>(E: (a: A, b: A) => boolean): Eq<Box<A>>; // TS9012
/** @impl Eq<Box<A>> */ export declare function eqBoxOther<A, B>(E: Eq<B>): Eq<Box<A>>; // TS9012
/** @impl Eq<Box<A>> */ export declare function eqBoxOfSet<A>(E: Eq<Set<A>>): Eq<Box<A>>; // TS9012
/** @impl Eq<{ v: A }> */ export declare function eqShape<A>(E: Eq<A>): Eq<{ v: A }>; // TS9012
/** @impl Eq<Row<K, V>> */ export declare function eqRow<K extends string, V extends Record<K, number>>(): Eq<Row<K, V>>; // TS9012
// A long tag has to name the written type, and the type has to be written.
/** @impl Eq<Set<A>> */ declare function eqOther<A>(E: Eq<A>): Eq<A[]>; // TS9012
/** @impl Eq<string> */ export declare const eqWrong: Eq<number>; // TS9012
// It is the checker's type that counts, through an alias of the typeclass, or of the value if it has no annotation.
type ItemEq = Eq<Row<string, number>>;
type Text = string;
/** @impl Eq<string> */ export declare const eqAliased: ItemEq; // TS9012
/** @impl Eq<string> */ export const eqValue = eqWrong; // TS9012
/** @impl Eq<Row<Text, number>> */ export declare const eqItem: ItemEq;
/** @impl */ export const eqNothing = { equals: () => true, notEquals: () => false }; // TS9012
/** @impl */ export function eqNoType<A>(E: Eq<A>) { return E; } // TS9012
// Text that names another type than the written one, in each kind of type.
interface P { a: string }
interface R { c: string }
/** @impl Eq<Partial<R>> */ export declare const eqPartial: Eq<R>; // TS9012
/** @impl Eq<() => string> */ export declare const eqFunction: Eq<R>; // TS9012
/** @impl Eq<boolean | number> */ export declare const eqOtherUnion: Eq<P | boolean>; // TS9012
/** @impl Eq<[string, number]> */ export declare const eqOtherTuple: Eq<[P, number?]>; // TS9012
// Text that names another type constructor than the one of the annotation's type function.
/** @typeclass */ interface Functor<F> { readonly map: (fa: unknown, f: unknown) => F | undefined }
interface TypeFunction { readonly __kind__: unknown; readonly _: unknown }
class Real<T> { value!: T }
interface Other<T> { value: T }
interface OtherF extends TypeFunction { readonly _: Other<this["__kind__"]> }
interface _RealTag { readonly _tag: "Real" }
/** @impl Functor<Real> */ export declare const byText: Functor<_RealTag>; // TS9012
/** @impl Functor<Real> */ export declare const byMistake: Functor<OtherF>; // TS9012
// A head that adds `null` or `undefined` would fit nearly every type.
type Maybe<A> = A | null;
type Gone<A> = A | undefined;
/** @impl Eq<Maybe<A>> */ export declare function eqMaybe<A>(E: Eq<A>): Eq<Maybe<A>>; // TS9012
/** @impl Eq<Gone<A>> */ export declare function eqGone<A>(E: Eq<A>): Eq<Gone<A>>; // TS9012
