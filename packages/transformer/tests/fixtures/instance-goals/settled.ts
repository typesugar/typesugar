// The file says which instance its sets of strings use, and has a `Hash` that agrees with its `Eq`.
import { eqSet, eqString, type Eq, type Hash } from "@typesugar/std";
/** @impl Eq<string> */ export declare const eqAnyCase: Eq<string>;
/** @impl Hash<string> */ export declare const hashAnyCase: Hash<string>;
/** @impl Eq<Set<string>> */ export const eqTags: Eq<Set<string>> = eqSet(eqString);
/** @derive(Eq) */ interface Both { name: string; tags: Set<string> } // => name: eqAnyCase, tags: eqTags | TS9054 name
/** @derive(Eq) */ interface Deep { count: number; by: Map<number, Set<string>> } // => count: in place, by: eqMap(eqNumber, eqTags)
/** @derive(Eq) */ interface Other { name: string; by: Map<string, number> } // => name: eqAnyCase, by: eqMap(eqAnyCase, eqNumber) | TS9054 name
/** @derive(Eq, Hash) */ interface Key { name: string } // => Eq name: eqAnyCase | TS9054 name; Hash name: hashAnyCase | TS9054 name
