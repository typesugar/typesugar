// Declares derived constructors and companions for the files beside it.
import { Destructure } from "@typesugar/std";
import type { Eq } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "circle"; r: number } | { kind: "sq"; s: number };
/** @derive(Eq) */
export interface E1 { x: number }

// The default check hides that the name is undeclared, so it checks neither
// the constructor's argument nor that a value is used as a type.
export const c = Circle(/*!TS2345@expanded*/"a");
export let asType: /*!TS2749@expanded*/Circle;
