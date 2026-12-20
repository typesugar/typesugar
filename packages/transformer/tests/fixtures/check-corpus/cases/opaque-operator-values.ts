// A rewritten operator's result put in an @opaque type: TypeScript's own type
// for `a * b` is `number`, the expanded code's is `Rational`.
import "@typesugar/std/syntax/numeric/ops";
import { rational, type Rational } from "@typesugar/math";
import { Box } from "./boxes";

const half = rational(1n, 2n);
export const product = Box(half * half);
export const productValue: Rational = product.value;
export const /*!TS2322*/productText: string = product.value;
export const readBack: Rational = Box(half * half).value;
export const inList: Rational[] = [half].map((x) => Box(x * half).value);
export function multiply(a: Rational, b: Rational): Box<Rational> {
  return Box(a * b);
}
export const wrongProduct = (a: Rational, b: Rational): Box<string> => Box(/*!TS2322*/a * b);
