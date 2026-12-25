import { type Eq, eqSet, eqNumber, eqString } from "@typesugar/std";
type Loop = Map<string, Loop>;
type Grow<A> = Set<Grow<A[]>>;
type Json = string | Json[];
/** @impl Eq<A> */ export declare function eqAny<A>(): Eq<A>;
/** @impl Eq<A> */ export declare function eqReverse<A>(E: Eq<A>): Eq<A>;
/** @impl Eq<Box<A>> */ export declare function eqBoxBy<A>(E: (a: A, b: A) => boolean): Eq<Box<A>>;
/** @impl Eq<Box<A>> */ export declare function eqBoxOther<A, B>(E: Eq<B>): Eq<Box<A>>;
/** @impl Eq<Box<A>> */ export declare function eqBoxOfSet<A>(E: Eq<Set<A>>): Eq<Box<A>>;
interface Box<T> { value: T }
interface Goals { a: Eq<Loop>; b: Eq<Grow<string>>; c: Eq<Set<Json>> }
