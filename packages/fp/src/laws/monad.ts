/**
 * Monad Laws
 *
 * Laws for FlatMap and Monad typeclasses.
 *
 * Monad Laws:
 *   - Left identity: F.flatMap(F.pure(a), f) === f(a)
 *   - Right identity: F.flatMap(fa, F.pure) === fa
 *   - Associativity: F.flatMap(F.flatMap(fa, f), g) === F.flatMap(fa, a => F.flatMap(f(a), g))
 *
 * @module
 */

import type { FlatMap, Monad } from "../typeclasses/monad.js";
import type { Applicative } from "../typeclasses/applicative.js";
import type { Kind } from "../hkt.js";
import type { Law, LawSet } from "./types.js";
import { applyLaws, applicativeLaws } from "./applicative.js";
import type { EqFA } from "./types.js";

// ============================================================================
// FlatMap Laws
// ============================================================================

/** Ties `ap` to `flatMap`: a Monad and its Applicative must run effects in the same order. */
const apViaFlatMap = <F, A>(FM: FlatMap<F>, EqFA: EqFA<F, A>) => ({
  name: "ap via flatMap",
  arity: 2,
  description:
    "ap applies each function in turn: F.ap(fab, fa) === F.flatMap(fab, f => F.map(fa, f))",
  check: (fab: Kind<F, (a: A) => A>, fa: Kind<F, A>): boolean =>
    EqFA.equals(
      FM.ap(fab, fa),
      FM.flatMap(fab, (f: (a: A) => A) => FM.map(fa, f))
    ),
});

/**
 * Generate laws for a FlatMap instance.
 *
 * @param F - The FlatMap instance to verify
 * @param EqFA - Eq instance for comparing F[A] values
 * @returns Array of laws that must hold
 */
export function flatMapLaws<F, A>(FM: FlatMap<F>, EqFA: EqFA<F, A>): LawSet {
  return [
    // Include Apply laws
    ...applyLaws(FM, EqFA),

    {
      name: "associativity",
      arity: 3,
      proofHint: "associativity",
      description:
        "flatMap is associative: F.flatMap(F.flatMap(fa, f), g) === F.flatMap(fa, a => F.flatMap(f(a), g))",
      check: (fa: Kind<F, A>, f: (a: A) => Kind<F, A>, g: (a: A) => Kind<F, A>): boolean =>
        EqFA.equals(
          FM.flatMap(FM.flatMap(fa, f), g),
          FM.flatMap(fa, (a: A) => FM.flatMap(f(a), g))
        ),
    },
    apViaFlatMap(FM, EqFA),
  ] as unknown as LawSet;
}

// ============================================================================
// Monad Laws
// ============================================================================

/**
 * Generate laws for a Monad instance.
 *
 * @param M - The Monad instance to verify
 * @param EqFA - Eq instance for comparing F[A] values
 * @returns Array of laws that must hold
 */
export function monadLaws<F, A>(M: Monad<F>, EqFA: EqFA<F, A>): LawSet {
  return [
    // Include Applicative laws
    ...applicativeLaws(M, EqFA),

    // Monad-specific laws
    {
      name: "left identity",
      arity: 2,
      proofHint: "identity-left",
      description: "pure is left identity for flatMap: F.flatMap(F.pure(a), f) === f(a)",
      check: (a: A, f: (a: A) => Kind<F, A>): boolean => EqFA.equals(M.flatMap(M.pure(a), f), f(a)),
    },
    {
      name: "right identity",
      arity: 1,
      proofHint: "identity-right",
      description: "pure is right identity for flatMap: F.flatMap(fa, F.pure) === fa",
      check: (fa: Kind<F, A>): boolean => EqFA.equals(M.flatMap(fa, M.pure), fa),
    },
    {
      name: "associativity",
      arity: 3,
      proofHint: "associativity",
      description:
        "flatMap is associative: F.flatMap(F.flatMap(fa, f), g) === F.flatMap(fa, a => F.flatMap(f(a), g))",
      check: (fa: Kind<F, A>, f: (a: A) => Kind<F, A>, g: (a: A) => Kind<F, A>): boolean =>
        EqFA.equals(
          M.flatMap(M.flatMap(fa, f), g),
          M.flatMap(fa, (a: A) => M.flatMap(f(a), g))
        ),
    },
    {
      name: "map derived from flatMap",
      arity: 2,
      proofHint: "homomorphism",
      description:
        "map can be derived from flatMap: F.map(fa, f) === F.flatMap(fa, a => F.pure(f(a)))",
      check: (fa: Kind<F, A>, f: (a: A) => A): boolean =>
        EqFA.equals(
          M.map(fa, f),
          M.flatMap(fa, (a: A) => M.pure(f(a)))
        ),
    },
    apViaFlatMap(M, EqFA),
  ] as unknown as LawSet;
}

/**
 * Whether a program can recurse through `flatMap` `depth` times without
 * overflowing the stack. This is not a law every monad keeps: `IO` does, and
 * a monad whose `flatMap` calls its function directly (`Option`, `Either`,
 * `Array`) doesn't, once `depth` passes a few thousand.
 *
 * @param M - The Monad instance to verify
 * @param EqFA - Eq instance for comparing F[A] values. For a lazy monad it must run both
 * @param depth - Recursion depth to test (default: 10000)
 */
export function monadStackSafetyLaws<F, A>(
  M: Monad<F>,
  EqFA: EqFA<F, A>,
  depth: number = 10000
): LawSet {
  return [
    {
      name: "recursion stack safety",
      arity: 1,
      description: `a program that recurses through flatMap ${depth} times should not overflow the stack`,
      check: (a: A): boolean => {
        const loop = (n: number): Kind<F, A> =>
          n === 0 ? M.pure(a) : M.flatMap(M.pure(a), () => loop(n - 1));
        try {
          return EqFA.equals(loop(depth), M.pure(a));
        } catch (e) {
          if (e instanceof RangeError) return false;
          throw e;
        }
      },
    },
  ] as unknown as LawSet;
}
