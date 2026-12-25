// The fields of a derived type, in a file with an instance for string of its own (D6).
import type { Eq } from "@typesugar/std";
/** @impl Eq<string> */ export declare const eqAnyCase: Eq<string>;
/** @impl Eq<[string, string]> */ export declare const eqEitherWay: Eq<[string, string]>;
/** @derive(Eq) */ interface Name { name: string } // => TS9108 eqAnyCase is not used for name
/** @derive(Eq) */ interface Names { names: string[]; more?: string[] } // => TS9108 eqAnyCase is not used for names
/** @derive(Eq) */ interface Pair { pair: [string, string] } // => derived
/** @derive(Eq) */ interface Count { count: number; dates: Set<Date> } // => derived
/** @derive(Eq) */ interface Tags { tags: Set<string> } // => derived
/** @derive(Eq) */ interface Both { name: string; tags: Set<string> } // => TS9106 name compares its string with ===, tags with eqAnyCase
/** @derive(Eq) */ interface Deep { names: string[]; by: Map<number, Set<string>> } // => TS9106 names compares its string with ===, by with eqAnyCase
