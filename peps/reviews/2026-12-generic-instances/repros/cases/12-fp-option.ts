import type { Option, Either } from "@typesugar/fp";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface P { name: Option<string> }
/** @derive(Eq) */
export interface Q { name: Either<string, number> }
