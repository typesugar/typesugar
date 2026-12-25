// Declarations that can't be generic instances (each prints TS9012), and types that have no end.
import type { Eq } from "@typesugar/std";
interface Box<T> { value: T }
interface Row<K, V> { k: K; v: V }
/** @impl Eq<A> */ export declare function eqAny<A>(): Eq<A>;
/** @impl Eq<A> */ export declare function eqReverse<A>(E: Eq<A>): Eq<A>;
/** @impl Eq<Box<A>> */ export declare function eqBoxBy<A>(E: (a: A, b: A) => boolean): Eq<Box<A>>;
/** @impl Eq<Box<A>> */ export declare function eqBoxOther<A, B>(E: Eq<B>): Eq<Box<A>>;
/** @impl Eq<Box<A>> */ export declare function eqBoxOfSet<A>(E: Eq<Set<A>>): Eq<Box<A>>;
/** @impl Eq<{ v: A }> */ export declare function eqShape<A>(E: Eq<A>): Eq<{ v: A }>;
/** @impl Eq<Row<K, V>> */ export declare function eqRow<K extends string, V extends Record<K, number>>(): Eq<Row<K, V>>;
type Loop = Map<string, Loop>;
type Grow<A> = Set<Grow<A[]>>;
type Wide<A> = Map<Wide<A[]>, Wide<A[]>>;
type Json = string | Json[];
interface Goals {
  item: Eq<Row<string, number>>; // => eqItem
  a: Eq<Loop>; // => the type contains itself: Eq<Loop> needs Eq<Loop>
  b: Eq<Grow<string>>; // => still growing after 32 levels: Eq<Grow<string>> needs Eq<Grow<string[]>>
  c: Eq<Wide<string>>; // => still growing after 32 levels: Eq<Wide<string>> needs Eq<Wide<string[]>>
  d: Eq<Set<Json>>; // => no instance: Eq<Set<Json>> needs Eq<Json>
}
// A long tag has to name the written type, and the type has to be written.
/** @impl Eq<Set<A>> */ declare function eqOther<A>(E: Eq<A>): Eq<A[]>;
/** @impl Eq<string> */ export declare const eqWrong: Eq<number>;
// It is the checker's type that counts, through an alias of the typeclass, or of the value if it has no annotation.
type ItemEq = Eq<Row<string, number>>;
type Text = string;
/** @impl Eq<string> */ export declare const eqAliased: ItemEq;
/** @impl Eq<string> */ export const eqValue = eqWrong;
/** @impl Eq<Row<Text, number>> */ export declare const eqItem: ItemEq;
/** @impl */ export const eqNothing = { equals: () => true, notEquals: () => false };
/** @impl */ export function eqNoType<A>(E: Eq<A>) { return E; }
