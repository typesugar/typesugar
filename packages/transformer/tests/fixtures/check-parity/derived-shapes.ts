// Declares derived constructors and companions for the files beside it.
import { Destructure } from "@typesugar/std";
import type { Eq } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "circle"; r: number } | { kind: "sq"; s: number };
/** @derive(Eq) */
export interface E1 { x: number }

// Both checks read a file that uses what a derive makes in the expansion: a constructor's argument,
// the constructor as a type, and a method that a companion doesn't have.
export const c = Circle(/*!TS2345*/"a");
export let asType: /*!TS2749*/Circle;
export const noSuch = E1.Eq./*!TS2339*/nope({ x: 1 });
