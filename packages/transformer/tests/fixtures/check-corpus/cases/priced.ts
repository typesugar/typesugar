// Values whose type an operator or a `match` gives them, for another file to
// put in an @opaque type (PEP-060 item 3 W2).
import "typesugar";
import "@typesugar/std/syntax/numeric/ops";
import { rational, type Rational } from "@typesugar/math";
import { match } from "@typesugar/std";

export type Plan = { kind: "free" } | { kind: "paid" };

export const VAT = rational(1n, 5n) * rational(1n, 2n);
export const scale = (r: Rational) => r * VAT;
export const rates = { vat: rational(1n, 5n) * rational(1n, 2n) };
export const price = (p: Plan) => match(p).case({ kind: "free" }).then(0).case({ kind: "paid" }).then(1);
export class Line {
  constructor(readonly unit: Rational) {}
  get total() { return this.unit * VAT; }
  twice() { return this.unit + this.unit; }
}
export function* steps() { yield VAT * VAT; }
export const LIMIT = 10;
