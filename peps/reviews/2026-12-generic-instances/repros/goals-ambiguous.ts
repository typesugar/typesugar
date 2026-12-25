// The same `Eq<string>` that came with another import, with `Eq` imported from `@typesugar/std`: both are at one distance.
import type { Eq } from "@typesugar/std";
import { other } from "./scope/text.js";
/** @derive(Eq) */ interface Text { name: string } // => TS9052 eqString and eqAnyCase both fit: Eq<string>
/** @derive(Eq) */ interface Count { n: number } // => n: in place
