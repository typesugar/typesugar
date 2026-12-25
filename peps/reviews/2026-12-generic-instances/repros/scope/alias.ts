// Aliases of generic aliases, and the instances for the aliases they name.
import type { Eq } from "@typesugar/std";
export interface Left<E, A> { left: E; a?: A }
export interface Right<E, A> { right: A; e?: E }
export type Either<E, A> = Left<E, A> | Right<E, A>;
/** @impl Eq<Either<E, A>> */ export declare function eqEither<E, A>(EE: Eq<E>, EA: Eq<A>): Eq<Either<E, A>>;
/** @impl Json<Either<E, A>> */ export declare function jsonEither<E, A>(JE: import("@typesugar/std").Json<E>, JA: import("@typesugar/std").Json<A>): import("@typesugar/std").Json<Either<E, A>>;
export type Outcome = Either<string, number>;
