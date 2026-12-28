// Directives above uses of derived values, in a file that is read in the expansion. One above a right
// use hides nothing, so `@ts-expect-error` is unused, and one above a mistake hides that mistake only.
import type { Destructure } from "@typesugar/std";
import type { Eq } from "typesugar";

/** @derive(Eq) */
export interface Vec {
  v: number;
}
/** @derive(Destructure) */
export interface Pt {
  x: number;
}

/*!TS2578*/// @ts-expect-error
export const right = Vec.Eq.equals({ v: 1 }, { v: 1 });
/*!TS2578*/// @ts-expect-error
export const made = Pt(1).x;
// @ts-expect-error: no such instance
export const wrong = Vec.Ord;
// @ts-expect-error: a wrong argument
export const wrongArgument = Pt("one");

// The expansion of a destructuring pattern can be several statements.
// @ts-ignore
export const { v, none } = { v: 1 };
export const /*!TS2322*/after: string = v;
// @ts-ignore
export const { ["x"]: x = Vec.None } = Pt(1);
export const last = Vec./*!TS2339*/Last;
