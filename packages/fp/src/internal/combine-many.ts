/**
 * Internal: combining many values at once, for semigroups whose `combine`
 * copies its left operand. Combining those one at a time is quadratic.
 *
 * The fast path belongs to the `combine` function, not to the instance, so an
 * instance built from another with its own `combine` never picks up the wrong one.
 *
 * @internal Not part of the public API.
 */
import type { Semigroup } from "../typeclasses/semigroup.js";

type Combine<A> = (x: A, y: A) => A;
type CombineMany<A> = (xs: readonly A[]) => A;

const fastPaths = new WeakMap<Combine<never>, CombineMany<never>>();

/** Declare that `many(xs)` gives what combining the non-empty `xs` one at a time gives. */
export function withCombineMany<A>(combine: Combine<A>, many: CombineMany<A>): Combine<A> {
  fastPaths.set(combine as Combine<never>, many as unknown as CombineMany<never>);
  return combine;
}

/** Combine the non-empty `xs` in order. */
export function combineMany<A>(S: Semigroup<A>, xs: readonly A[]): A {
  const many = fastPaths.get(S.combine as Combine<never>) as CombineMany<A> | undefined;
  return many !== undefined && xs.length > 1 ? many(xs) : xs.reduce((x, y) => S.combine(x, y));
}

/** `combine` for arrays. */
export const concatArrays: Combine<unknown[]> = withCombineMany(
  (x, y) => [...x, ...y],
  (xs) => {
    const out: unknown[] = [];
    xs.forEach((x) => {
      for (const a of x) out.push(a);
    });
    return out;
  }
);

/** The fast path when `combine` copies its left operand and shares its right one. */
export function fromTheRight<A>(combine: Combine<A>): CombineMany<A> {
  return (xs) => xs.reduceRight((acc, x) => combine(x, acc));
}
