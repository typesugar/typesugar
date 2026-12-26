// A constant that only names `eqString`, from a library's `.d.ts`: the value isn't there, so it counts as another instance.
import type { Eq, Hash } from "@typesugar/std";
import { eqText } from "./scope/built.js";
/** @derive(Eq) */ interface Name { name: string } // => name: eqText | TS9054 name
/** @derive(Eq, Hash) */ interface Key { name: string } // => Eq name: eqText | TS9054 name; Hash name: in place | TS9109 name
