// The way out of both warnings: declare std's in the file. The nearest wins, and here its value can be read.
import { eqString, type Eq, type Hash } from "@typesugar/std";
import { eqText } from "./scope/built.js";
/** @impl */ const eqName: Eq<string> = eqString;
/** @derive(Eq) */ interface Name { name: string } // => name: in place
/** @derive(Eq, Hash) */ interface Key { name: string } // => Eq name: in place; Hash name: in place
