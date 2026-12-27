// The same `Eq<string>` that came with another import, with `Eq` imported from `typesugar`: it is nearer than std's.
import type { Eq } from "typesugar";
import { other } from "./scope/text.js";
/** @derive(Eq) */ interface Text { name: string; n: number } // => name: eqAnyCase, n: in place | TS9053 eqAnyCase is used, not eqString
/** @derive(Eq) */ interface Texts { names: string[] } // => names: eqArray(eqAnyCase) | TS9053 eqAnyCase is used, not eqString
