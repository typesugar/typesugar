// The fields of a derived type, in a file with its own `Eq<string>`: every field is looked up in the same way.
import type { Debug, Eq, Hash, Json } from "@typesugar/std";
/** @impl Eq<string> */ export declare const eqAnyCase: Eq<string>;
/** @impl Eq<[string, string]> */ export declare const eqEitherWay: Eq<[string, string]>;
/** @derive(Eq) */ interface Name { name: string } // => name: eqAnyCase | TS9054 name
/** @derive(Eq) */ interface Names { names: string[]; more?: string[] } // => names: eqArray(eqAnyCase), more: eqArray(eqAnyCase) | TS9054 names, more
/** @derive(Eq) */ interface Pair { pair: [string, string] } // => pair: eqEitherWay | TS9054 pair
/** @derive(Eq) */ interface Count { count: number; dates: Set<Date> } // => count: in place, dates: eqSet(eqDate)
/** @derive(Eq) */ interface Tags { tags: Set<string> } // => tags: eqSet(eqAnyCase)
/** @derive(Eq) */ interface Both { name: string; tags: Set<string> } // => name: eqAnyCase, tags: eqSet(eqAnyCase) | TS9054 name
/** @derive(Eq) */ interface Deep { names: string[]; by: Map<number, Set<string>> } // => names: eqArray(eqAnyCase), by: eqMap(eqNumber, eqSet(eqAnyCase)) | TS9054 names
/** @derive(Eq) */ interface Mixed { four: [string, number, boolean, string] } // => four: [eqAnyCase, in place, in place, eqAnyCase] | TS9054 four
/** @derive(Eq) */ interface Maybe { note: string | null; size: "s" | "m"; n: number | null } // => note: eqAnyCase, size: eqAnyCase, n: in place | TS9054 note, size
/** @derive(Eq, Hash) */ interface Key { name: string; n: number } // => Eq name: eqAnyCase, n: in place | TS9054 name; Hash name: in place, n: in place | TS9109 name
/** @derive(Eq, Hash) */ interface Keys { tags: Set<string>; n: number } // => Eq tags: eqSet(eqAnyCase), n: in place; Hash tags: hashSet(hashString), n: in place | TS9109 tags
type Sku = string & { readonly __sku: true };
/** @derive(Eq) */ interface Part { sku: Sku; skus: Sku[] } // => sku: eqAnyCase, skus: eqArray(eqAnyCase) | TS9054 sku, skus
// `Json` and `Debug` ignored every instance on 0.5.0, whatever the field's type.
interface Money { cents: number }
/** @impl */ export declare const jsonMoney: Json<Money>;
/** @derive(Json, Debug) */ interface Bill { m: Money; all: Money[]; n: number } // => Json m: jsonMoney, all: jsonArray(jsonMoney), n: in place | TS9054 m, all; Debug m: in place, all: in place, n: in place
