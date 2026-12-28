// The same library from its source: no warning.
import type { Eq, Hash } from "@typesugar/std";
import { eqText } from "./scope/source.js";
/** @derive(Eq, Hash) */ interface Key { name: string } // => Eq name: in place; Hash name: in place
