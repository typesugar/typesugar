import "typesugar/required";
import * as ops from "./instances-lib.js";
import type { Numeric } from "./instances-lib.js";

function twice<A>(a: A, N: Numeric<A>): A {
  return N.add(a, a);
}

const all = { ...ops };
export const spread = twice(1, all.numericNumber);
