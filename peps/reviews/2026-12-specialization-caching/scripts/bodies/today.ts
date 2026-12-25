import "typesugar/required";
/** @typeclass */
interface Eq<A> {
  equals(a: A, b: A): boolean;
}
/** @impl Eq<number> */
const eqNum: Eq<number> = { equals: (a, b) => a === b };
function others<A>(items: readonly A[], x: A, E: Eq<A>): number {
  const kept: A[] = items.filter((k) => !E.equals(k, x));
  return kept.length;
}
export const n = others([1, 2], 1, eqNum);
