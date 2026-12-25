import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import type { Eq } from "@typesugar/std";
const a = new Date(1), b = new Date(1);
console.log(a === b);
