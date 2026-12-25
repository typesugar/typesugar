import "typesugar/required";
import { eqArray, eqNumber, type Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface P { xs: number[] }
// eslint-disable-next-line no-sparse-arrays
const a = { xs: [, 1] as number[] }, b = { xs: [0, 1] };
export const derived = P.Eq.equals(a, b);
export const std = eqArray(eqNumber).equals(a.xs, b.xs);
