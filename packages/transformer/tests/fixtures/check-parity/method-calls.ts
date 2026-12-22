// Extension and typeclass method calls. The default check hides TS2339 on the
// method, then checks an extension call's arguments and result, but not a
// callback's body, and nothing of a derived instance's call.
import { clamp, each } from "./extensions.js";
import type { Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq";

const n: number = 5;
export const ok = n.clamp(1, 2);
export const argument = n.clamp(/*!TS2345*/"a", 2);
export const /*!TS2322*/result: string = n.clamp(1, 2);
export const callback = [1, 2].each((x) => x./*!TS2339@expanded*/foo);

/** @derive(Eq) */
export interface Point { x: number }
declare const p: Point;
export const same = p.equals({ x: 1 });
export const operand = p.equals(/*!TS2345@expanded*/5);
export const noSuch = Point.Eq./*!TS2339@expanded*/nope(p);

// Not rewritten past the first call: a TypeError at run time.
/** @extension */
export function half(x: number): number { return x / 2; }
export const chained = (8).half()./*!TS2339@expanded*/half();

// Valid: a same-file instance, and a derive on an alias.
export interface M { m: number }
/** @impl Eq<M> */
export const eqM: Eq<M> = { equals: (a, b) => a.m === b.m, notEquals: (a, b) => a.m !== b.m };
/** @derive(Eq) */
export type E2 = { x: number };
export const byImpl = (m: M): boolean => m./*!TS2339@source*/equals({ m: 1 });
export const byAlias = (e: E2): boolean => e./*!TS2339@source*/equals({ x: 1 });
