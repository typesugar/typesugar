import "typesugar/required";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Tagged<Tag> { value: number }
const x: Tagged<"km"> = { value: 1 };
export const same = Tagged.Eq.equals(x, x);
