import "typesugar/required";
/** @typeclass */
interface Eq2<A> {
  equals(a: A, b: A): boolean;
}
/** @impl Eq2<number> */
const eqId: Eq2<number> = { equals: (a, b) => a === b };
let has = <A>(xs: A[], x: A, E: Eq2<A>): boolean => xs.some((y) => E.equals(y, x));
const a = has([1], 1, eqId);
has = () => false;
console.log(a, has([1], 1, eqId));
