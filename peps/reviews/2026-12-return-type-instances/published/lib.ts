// A package with a generic function, published as a .d.ts. TypeScript infers these exports' types and prints them.
import type { Kind } from "kind";
import { optM, type Monad } from "../types.js";
export function half<F>(n: number, M: Monad<F>): Kind<F, number> {
  return M.pure(n / 2);
}
export const inferred = half(4, optM);
export const inferredGeneric = <F>(M: Monad<F>) => M.map(M.pure(1), (n) => String(n));
