// OperatorOverload and RewrittenOperatorResult: operators on a Rational are
// rewritten to instance calls; an operator on a type with no instance, and a
// rewritten result used at the wrong type, are reported. From
// packages/transformer/tests/operator-check-diagnostics.test.ts.
import "@typesugar/std/syntax/numeric/ops";
import "@typesugar/std/syntax/fractional/ops";
import { rational, rationalToString, type Rational } from "@typesugar/math";
const a = rational(1n, 2n);
const b = rational(1n, 3n);
const c = rational(1n, 4n);

export const r1 = a + b * c;
export const r3 = a * b - c / a;
const typed: Rational = a * b;
console.log(rationalToString(typed), rationalToString(r1), rationalToString(r3));

interface V { x: number }
const v: V = { x: 1 };
export const notRewritten = /*!TS2362*/v * /*!TS2363*/v;
export const /*!TS2322*/wrongTarget: string = a * b;
