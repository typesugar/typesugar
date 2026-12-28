// Calls before typesugar has put an instance in. The comment is what `wanted.mjs` reads as the wanted type.
import type { Kind } from "kind";
import type { Either, Functor, Monad, MonadError, Opt } from "../types.js";
declare function one<F>(M?: Monad<F>): Kind<F, number>;
declare function half<F>(n: number, M?: MonadError<F, string>): Kind<F, number>;
declare function lift<F, A>(a: A, M?: Monad<F>): Kind<F, A>;
declare function none<F, A>(M?: Monad<F>): Kind<F, A>;
declare function twice<F, A>(fa: Kind<F, A>, f: (a: A) => A, M?: Functor<F>): Kind<F, A>;
declare function both<F, A, B>(a: Kind<F, A>, b: Kind<F, B>, M?: Monad<F>): Kind<F, [A, B]>;
declare function trav<F, A, B>(xs: A[], f: (a: A) => Kind<F, B>, M?: Monad<F>): Kind<F, B[]>;
declare function travO<A, B>(xs: A[], f: (a: A) => Option<B>): Option<B[]>; // `trav` with its instance
declare function id<T>(x: T): T;
declare function log(...xs: any[]): void;
declare function mapU<A, B>(x: A | undefined, f: (a: A) => B): B | undefined;
declare function run<E, A>(f: () => Either<E, A>, or: A): A;
declare function flat<F, A, B>(fa: Kind<F, A>, f: (a: A) => Kind<F, B>, M?: Monad<F>): Kind<F, B>;
declare function flatO<A, B>(fa: Option<A>, f: (a: A) => Option<B>): Option<B>; // `flat` with its instance
declare function fold<E, A>(x: Either<E, A>, f: (e: E) => number, g: (a: A) => number): number;
declare function size(e: string): number;
declare function mapO<A, B>(x: Option<A>, f: (a: A) => B): Option<B>;
declare const e: Either<string, number>;
declare const some: Opt<number>;
declare const o: Option<number>;
type Option<A> = A | null;
type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
export const a1: Option<number> = one(); // Option<number>
export const a2: Opt<number> | undefined = one(); // Opt<number> | undefined
export const a3: { x?: Either<string, number> } = { x: half(4) }; // Either<string, number> | undefined
export const a4: Option<Either<string, number>> = lift(e); // Option<Either<string, number>>
export const a5: Option<"a" | "b"> = lift("a"); // Option<"a" | "b">
export const a6: Option<number> = none(); // Option<number>
// Nothing is wanted
export const a7 = one(); // nothing
export const a8 = id(one()); // nothing
log(one()); // nothing
export const a9 = Promise.resolve(1).then(() => one()); // nothing
// In a callback, and in another generic call
export const b1: Option<number>[] = [1].map(() => one()); // Option<number>
export const b2: Option<number> = id(one()); // Option<number>
export const b3: Result<number, string>[] = [1].map(() => half(4)); // Result<number, string>
export const b4: Opt<number>[] = id([1].map(() => id(one()))); // Opt<number>
export async function b5(): Promise<Option<number>> {
  return one(); // Option<number>
}
// What `await` and an `async` function want is what is inside the promise
export const b6: Promise<Option<number>>[] = [1].map(async () => one()); // Option<number>
export async function b7() {
  const x: Option<number> = await one(); // Option<number>
  return x;
}
export const b8: Promise<Option<number>[]> = Promise.all([1].map(async () => one())); // Option<number>
// In a call whose own type parameters only this call decides
export const b9 = fold(half(4), size, id); // Either<string, unknown>
export const b10 = mapO(lift(3), (n) => n); // null
export const b12 = mapU(lift(3), (n) => n); // undefined
export const b11 = run(() => half(4), 0); // Either<unknown, 0>
// A call with others in it that lack their instance too: the outer one is read first, and the inner ones once it has its instance
export const e1: Option<string[]> = trav([1], () => lift("a")); // later, Option<string[]>
export const e2: Option<[number, string]> = both(one(), lift("a")); // later, later, Option<[number, string]>
export const e3: Option<string[]> = travO([1], () => lift("a")); // Option<string>
export const e4: Either<string, number[]>[] = [1].map(
  (k) => trav([k], (n) => half(n)) // later, Either<string, number[]>
);
export const e5: Either<string, number[]> = id(trav([1], (n) => half(n))); // later, Either<string, number[]>
export const e6: Option<number[]> = flatO(
  o,
  (a) => flat(one(), (b) => lift([a, b])) // later, later, Option<number[]>
);
// In a function that is generic itself
export function c1<G>(_: Monad<G>): Kind<G, number> {
  return one(); // G
}
export function c2<G>(_: Monad<G>): Kind<G, number> | undefined {
  return one(); // Kind<G, number> | undefined
}
// An argument is asked before the place of the call
export const d1 = twice(some, (n) => n + 1); // Opt<number>
export const d2: unknown = twice(o, (n) => n + 1); // Option<number>
