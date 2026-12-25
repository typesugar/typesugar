// The same `Eq<string>` that came with another import, with `Eq` imported from `@typesugar/std`: std's own is a default, and the farthest.
import type { Eq } from "@typesugar/std";
import { other } from "./scope/text.js";
/** @derive(Eq) */ interface Text { name: string } // => name: eqAnyCase | TS9053 eqAnyCase is used, not eqString
/** @derive(Eq) */ interface Count { n: number } // => n: in place
