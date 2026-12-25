import "typesugar/required";
/** @typeclass */
interface Eq<A> {
  equals(a: A, b: A): boolean;
}
/** @impl Eq<number> */
const eqNum: Eq<number> = { equals: (a, b) => a === b };
function find<A>(items: A[], target: A, E: Eq<A>): number {
  return items.findIndex((x) => E.equals(x, target));
}
export function one(xs: number[]): number {
  return find(xs, 1, eqNum);
}
export function two(xs: number[]): number {
  return find(xs, 2, eqNum);
}
export function three(xs: number[]): number {
  let n = 0;
  for (const x of xs) {
    n += find(xs, x, eqNum);
  }
  return n;
}
export const four = (xs: number[]): number => find(xs, 4, eqNum);
