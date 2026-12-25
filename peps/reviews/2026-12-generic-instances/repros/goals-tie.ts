// Two equally good instances at one distance, and the way out: import one by name.
import type { Eq } from "@typesugar/std";
import { helper } from "./scope/bag.js";
import { helperToo } from "./scope/bag-too.js";
import { third, eqPicked } from "./scope/picked.js";
import { fourth } from "./scope/picked-too.js";
interface Goals {
  a: Eq<string[]>; // => TS9052 eqBag and eqBagToo both fit: Eq<string[]>
  b: Eq<Set<number>>; // => eqPicked
}
