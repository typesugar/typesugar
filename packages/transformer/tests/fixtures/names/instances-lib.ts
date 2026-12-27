import "typesugar/required";

/** @typeclass */
export interface Numeric<A> {
  add(a: A, b: A): A;
}
/** @impl Numeric<number> */
export const numericNumber: Numeric<number> = { add: (a, b) => a + b };
