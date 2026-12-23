// Operators rewritten to instance calls. V has a Numeric instance; tsc types
// `a * b` as number.
import type { Numeric, Semigroup } from "@typesugar/std";
import "@typesugar/std/syntax/numeric/ops";
import "@typesugar/std/syntax/semigroup/ops";

export interface V { x: number }
/** @impl Numeric<V> */
export const numericV: Numeric<V> = {
  add: (a, b) => ({ x: a.x + b.x }),
  mul: (a, b) => ({ x: a.x * b.x }),
} as Numeric<V>;
declare const a: V, b: V;
declare function make(o: { k: V }): V;

// Hidden by the default check: it judges the whole initializer, not the
// property the error is on.
export const nested: V = /*!TS2322@expanded*/a + make({ k: 5 });
// Hidden: the opted-out operator is not rewritten.
/** @derive(Semigroup) */
export interface P { x: string }
export function off(p: P, q: P) { "use no typesugar operators"; return /*!TS2365@expanded*/p + q; }

// Valid, but the default check covers only initializers, assignments, returns
// and arguments.
export const direct: V = a * b;
export const list: V[] = [/*!TS2322@source*/a * b];
export const field: { n: V } = { /*!TS2322@source*/n: a * b };
export const arrow = (): V => /*!TS2322@source*/a * b;
export const either = (s: boolean): V => { const /*!TS2322@source*/r: V = s ? a * b : a; return r; };
export class K { /*!TS2322@source*/v: V = a * b; }
export const dflt = (/*!TS2322@source*/v: V = a * b): V => v;
// Both report these, the first at different places.
export const /*!TS2322@expanded*/wrong: string = /*!TS2322@source*/a + b;
export const control = make({ /*!TS2322*/k: 5 });
