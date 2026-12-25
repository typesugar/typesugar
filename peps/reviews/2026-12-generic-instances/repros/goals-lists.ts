// Instances for arrays and tuples that come with imports made for something else.
import type { Eq } from "@typesugar/std";
import { helper } from "./scope/bag.js";
import { helperToo } from "./scope/bag-too.js";
/** @derive(Eq) */ interface Pair { pair: [string, number] } // => TS9053 eqPair is used for pair
/** @derive(Eq) */ interface Bag { tags: string[] } // => TS9052 eqBag and eqBagToo both fit: Eq<string[]>
/** @derive(Eq) */ interface Counts { counts: number[] } // => derived
