import { lift, type Mappable } from "./functor.js";
import { describe, sum } from "./blocks.js";
import { match } from "@typesugar/std";
interface Same<F> { read<A>(fa: F<A>): A; keep<A>(fa: F<A>): F<A>; }
export const read = <F, A>(S: Same<F>, M: Mappable<F>, fa: F<A>): A => S.read(M.map(S.keep(fa), (a) => a));
type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };
export const area = (s: Shape) => match(s).case({ kind: "circle", r: Number }).then(({ r }) => r * r).else(0);
export const used = [lift, describe(1), sum] as const;
