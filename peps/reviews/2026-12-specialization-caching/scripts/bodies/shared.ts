import "typesugar/required";
/** @typeclass */
interface Eq<A> {
  equals(a: A, b: A): boolean;
}
interface User {
  id: string;
  name: string;
}
/** @impl Eq<number> */
const eqNum: Eq<number> = { equals: (a, b) => a === b };
/** @impl Eq<User> */
const eqUser: Eq<User> = { equals: (a, b) => a.id === b.id };
function unique<A>(items: readonly A[], E: Eq<A>): A[] {
  const kept: A[] = [];
  for (const item of items) {
    if (!kept.some((k) => E.equals(k, item))) kept.push(item);
  }
  return kept;
}
export function a1(xs: number[]): number {
  return unique(xs, eqNum).length;
}
export function a2(xs: number[]): number[] {
  return unique(xs, eqNum);
}
export function a3(xs: number[]): boolean {
  return unique(xs, eqNum).length === xs.length;
}
export function a4(xs: User[]): number {
  return unique(xs, eqUser).length;
}
export function a5(xs: User[]): string[] {
  return unique(xs, eqUser).map((u) => u.name);
}
export function a6(xs: User[]): User | undefined {
  return unique(xs, eqUser)[0];
}
