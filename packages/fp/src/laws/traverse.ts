/**
 * Traverse Laws
 *
 * Laws for the Traverse typeclass.
 *
 * Traverse Laws:
 *   - Identity: traverse(Id)(fa, Id.pure) === Id.pure(fa)
 *   - Composition: traverse composition is associative
 *   - Naturality: natural transformations commute with traverse
 *
 * @module
 */

import { type Traverse, sequence } from "../typeclasses/traverse.js";
import type { Applicative } from "../typeclasses/applicative.js";
import type { Kind } from "../hkt.js";
import type { Law, LawSet } from "./types.js";
import { functorLaws } from "./functor.js";
import type { EqFA } from "./types.js";
import { foldableLaws } from "./foldable.js";
import type { Monoid } from "../typeclasses/semigroup.js";
import type { Eq } from "../typeclasses/eq.js";

// ============================================================================
// Identity Applicative (for testing)
// ============================================================================

/**
 * The Identity applicative - used for testing traverse laws.
 * Identity<A> = A, with pure(a) = a and ap(f, a) = f(a)
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const idApplicative: Applicative<any> = {
  map: <A, B>(fa: A, f: (a: A) => B): B => f(fa),
  ap: <A, B>(fab: (a: A) => B, fa: A): B => fab(fa),
  pure: <A>(a: A): A => a,
};

// ============================================================================
// Traverse Laws
// ============================================================================

/**
 * Generate laws for a Traverse instance.
 *
 * @param T - The Traverse instance to verify
 * @param EqFA - Eq instance for comparing F[A] values
 * @returns Array of laws that must hold
 */
export function traverseLaws<F, A>(T: Traverse<F>, EqFA: EqFA<F, A>): LawSet {
  return [
    // Include Functor laws
    ...functorLaws(T, EqFA),

    {
      name: "identity",
      arity: 1,
      proofHint: "identity-left",
      description: "Traversing with identity is identity: traverse(Id)(fa, pure) === pure(fa)",
      check: (fa: Kind<F, A>): boolean => {
        // traverse with identity applicative should be identity
        const result = T.traverse(idApplicative)(fa, (a: A) => idApplicative.pure(a));
        return EqFA.equals(result as Kind<F, A>, fa);
      },
    },
  ] as unknown as LawSet;
}

/**
 * Generate traverse laws with a specific applicative.
 *
 * @param T - The Traverse instance to verify
 * @param G - The Applicative to traverse into
 * @param EqGFA - Eq instance for comparing G[F[A]] values
 * @returns Array of laws that must hold
 */
export function traverseLawsWithApplicative<F, G, A>(
  T: Traverse<F>,
  Ap: Applicative<G>,
  EqGFA: { readonly equals: (x: Kind<G, Kind<F, A>>, y: Kind<G, Kind<F, A>>) => boolean }
): LawSet {
  return [
    {
      name: "traverse with pure",
      arity: 1,
      description: "traverse(G)(fa, G.pure) === G.pure(fa)",
      check: (fa: Kind<F, A>): boolean => {
        const left = T.traverse(Ap)(fa, Ap.pure);
        const right = Ap.pure(fa);
        return EqGFA.equals(left, right);
      },
    },
  ] as unknown as LawSet;
}

/**
 * Generate sequence laws derived from traverse.
 *
 * @param T - The Traverse instance to verify
 * @param Ap - The Applicative to sequence
 * @param EqGFA - Eq instance for comparing G[F[A]] values
 * @returns Array of sequence-related laws
 */
export function sequenceLaws<F, G, A>(
  T: Traverse<F>,
  Ap: Applicative<G>,
  EqGFA: { readonly equals: (x: Kind<G, Kind<F, A>>, y: Kind<G, Kind<F, A>>) => boolean }
): LawSet {
  return [
    {
      name: "sequence naturality",
      arity: 2,
      description:
        "mapping before or after sequencing is the same: traverse(fga, ga => G.map(ga, f)) === G.map(sequence(fga), fa => F.map(fa, f))",
      check: (fga: Kind<F, Kind<G, A>>, f: (a: A) => A): boolean =>
        EqGFA.equals(
          T.traverse(Ap)(fga, (ga: Kind<G, A>) => Ap.map(ga, f)),
          Ap.map(sequence(T)(Ap)(fga), (fa: Kind<F, A>) => T.map(fa, f))
        ),
    },
  ] as unknown as LawSet;
}
