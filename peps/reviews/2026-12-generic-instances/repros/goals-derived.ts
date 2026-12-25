// The fields of a derived type, in a file with its own `Eq<string>`: every field is looked up in the same way.
import type { Eq, Hash } from "@typesugar/std";
/** @impl Eq<string> */ export declare const eqAnyCase: Eq<string>;
/** @impl Eq<[string, string]> */ export declare const eqEitherWay: Eq<[string, string]>;
/** @derive(Eq) */ interface Name { name: string } // => name: eqAnyCase
/** @derive(Eq) */ interface Names { names: string[]; more?: string[] } // => names: eqArray(eqAnyCase), more: eqArray(eqAnyCase)
/** @derive(Eq) */ interface Pair { pair: [string, string] } // => pair: eqEitherWay
/** @derive(Eq) */ interface Count { count: number; dates: Set<Date> } // => count: in place, dates: eqSet(eqDate)
/** @derive(Eq) */ interface Tags { tags: Set<string> } // => tags: eqSet(eqAnyCase)
/** @derive(Eq) */ interface Both { name: string; tags: Set<string> } // => name: eqAnyCase, tags: eqSet(eqAnyCase)
/** @derive(Eq) */ interface Deep { names: string[]; by: Map<number, Set<string>> } // => names: eqArray(eqAnyCase), by: eqMap(eqNumber, eqSet(eqAnyCase))
/** @derive(Eq) */ interface Mixed { four: [string, number, boolean, string] } // => four: [eqAnyCase, in place, in place, eqAnyCase]
/** @derive(Eq) */ interface Maybe { note: string | null; size: "s" | "m"; n: number | null } // => note: eqAnyCase, size: eqAnyCase, n: in place
/** @derive(Eq, Hash) */ interface Key { name: string; n: number } // => Eq name: eqAnyCase, n: in place; Hash name: in place, n: in place | TS9109 name
/** @derive(Eq, Hash) */ interface Keys { tags: Set<string>; n: number } // => Eq tags: eqSet(eqAnyCase), n: in place; Hash tags: hashSet(hashString), n: in place | TS9109 tags
