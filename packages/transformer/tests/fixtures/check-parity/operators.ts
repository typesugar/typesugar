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

// Both report this, at different places: the default check on the property.
export const nested: V = /*!TS2322@expanded*/a + make({ /*!TS2322@source*/k: 5 });
// Hidden: the opted-out operator is not rewritten.
/** @derive(Semigroup) */
export interface P { x: string }
export function off(p: P, q: P) { "use no typesugar operators"; return /*!TS2365@expanded*/p + q; }

// Valid in both, wherever the value goes.
export const direct: V = a * b;
export const list: V[] = [a * b];
export const field: { n: V } = { n: a * b };
export const arrow = (): V => a * b;
export const either = (s: boolean): V => { const r: V = s ? a * b : a; return r; };
export class K { v: V = a * b; }
export const dflt = (v: V = a * b): V => v;
export const orElse = (m?: V): V => m ?? a * b;
export const unpacked = ({ v = a * b }: { v?: V }): V => v;
// Both report these, the first at different places.
export const /*!TS2322@expanded*/wrong: string = /*!TS2322@source*/a + b;
export const control = make({ /*!TS2322*/k: 5 });
