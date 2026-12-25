import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { helper } from "./x56/bag.js";
import { helper2 } from "./x56/bag-too.js";
/** @derive(Eq) */
export interface P { tags: string[] }
console.log(helper, helper2, P.Eq.equals({ tags: ["a"] }, { tags: ["b"] }));
