// One instance that arrives through two imports made for something else.
import type { Eq } from "@typesugar/std";
import { other } from "./scope/text.js";
import { more } from "./scope/routes.js";
/** @derive(Eq) */ interface Text { name: string } // => name: eqAnyCase | TS9053 eqAnyCase is used, not eqString
