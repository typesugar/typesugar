/**
 * Foldable Laws
 *
 * Laws for the Foldable typeclass.
 *
 * Foldable Laws:
 *   - foldRight/foldLeft consistency: foldRight should be consistent with foldLeft
 *
 * @module
 */

import type { Foldable } from "../typeclasses/foldable.js";
import type { Monoid } from "../typeclasses/semigroup.js";
import type { Eq } from "../typeclasses/eq.js";
import type { Kind } from "../hkt.js";
import type { Law, LawSet } from "./types.js";

// ============================================================================
// Foldable Laws
// ============================================================================

/**
 * Generate laws for a Foldable instance.
 *
 * @param F - The Foldable instance to verify
 * @param M - Any monoid; it need not be commutative
 * @param EqM - Eq instance for comparing monoid results
 * @returns Array of laws that must hold
 */
export function foldableLaws<F, A, M>(
  Fld: Foldable<F>,
  Monoid: Monoid<M>,
  EqM: Eq<M>,
  toM: (a: A) => M
): LawSet {
  return [
    {
      name: "foldLeft/foldRight consistency",
      arity: 1,
      description: "foldLeft and foldRight should give the same result with a monoid",
      check: (fa: Kind<F, A>): boolean => {
        const left = Fld.foldLeft(fa, Monoid.empty(), (acc, a) => Monoid.combine(acc, toM(a)));
        const right = Fld.foldRight(fa, Monoid.empty(), (a, acc) => Monoid.combine(toM(a), acc));
        return EqM.equals(left, right);
      },
    },
  ] as unknown as LawSet;
}

/**
 * Generate ordering laws for a Foldable instance.
 * These verify that the foldable preserves element order correctly.
 *
 * @param F - The Foldable instance to verify
 * @param EqA - Eq instance for comparing elements
 * @returns Array of ordering laws
 */
export function foldableOrderLaws<F, A>(Fld: Foldable<F>, EqA: Eq<A>): LawSet {
  return [
    {
      name: "toList via foldLeft preserves order",
      arity: 1,
      description: "Elements collected via foldLeft maintain their order",
      check: (fa: Kind<F, A>): boolean => {
        const leftList = Fld.foldLeft<A, A[]>(fa, [], (acc, a) => [...acc, a]);
        // foldRight should give the same order when we cons from the right
        const rightList = Fld.foldRight<A, A[]>(fa, [], (a, acc) => [a, ...acc]);

        if (leftList.length !== rightList.length) return false;
        return leftList.every((a, i) => EqA.equals(a, rightList[i]));
      },
    },
  ] as unknown as LawSet;
}
