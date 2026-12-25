// Instances that come with imports made for something else, on primitive, array and tuple fields.
import type { Eq } from "@typesugar/std";
import { helper } from "./scope/bag.js";
import { helperToo } from "./scope/bag-too.js";
/** @derive(Eq) */ interface Pair { pair: [string, number] } // => pair: eqPair | TS9053 eqPair is used, not the derive's own way
/** @derive(Eq) */ interface Bag { tags: string[] } // => TS9052 eqBag and eqBagToo both fit: Eq<string[]>
/** @derive(Eq) */ interface Counts { counts: number[] } // => counts: in place
