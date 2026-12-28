// Types inferred from arguments, with F known and with F open
import type { Kind } from "kind";
import {
  optM,
  promM,
  some,
  type Applicative,
  type Functor,
  type Monad,
  type Opt,
} from "../types.js";
declare function traverse<F>(
  F: Applicative<F>
): <A, B>(xs: A[], f: (a: A) => Kind<F, B>) => Kind<F, B[]>;
export const a: Opt<string> = optM.map(some, (n) => n.toFixed());
export const b: Opt<number> = optM.flatMap(some, (n) => optM.pure(n + 1));
export const c: Promise<string[]> = traverse(promM)([1], async (n) => n.toFixed());
export function twice<F, A>(F: Functor<F>, fa: Kind<F, A>, f: (a: A) => A): Kind<F, A> {
  return F.map(F.map(fa, f), f);
}
export function open<F>(M: Monad<F>, fa: Kind<F, number>) {
  return M.flatMap(
    twice(M, fa, (n) => n + 1),
    (n) => M.pure(n.toFixed())
  );
}
export const d: Opt<string> = open(optM, some);
export function nested<F, G>(
  F: Monad<F>,
  G: Monad<G>,
  x: Kind<F, Kind<G, number>>
): Kind<F, Kind<G, string>> {
  return F.map(x, (g) => G.map(g, (n) => n.toFixed()));
}
export const e: Promise<Opt<string>> = nested(promM, optM, Promise.resolve(some));
export const f: Opt<string> = optM.map(some, (n) => n + 1); // want: error
export const g: <F>(fa: Kind<F, number>) => number = (fa) => fa; // want: error
