// The way out of D6's refusal: the file says which instance its sets of strings use.
import { eqSet, eqString, type Eq } from "@typesugar/std";
/** @impl Eq<string> */ export declare const eqAnyCase: Eq<string>;
/** @impl Eq<Set<string>> */ export const eqTags: Eq<Set<string>> = eqSet(eqString);
/** @derive(Eq) */ interface Both { name: string; tags: Set<string> } // => TS9108 eqAnyCase is not used for name
/** @derive(Eq) */ interface Deep { count: number; by: Map<number, Set<string>> } // => derived
/** @derive(Eq) */ interface Other { name: string; by: Map<string, number> } // => TS9106 name compares its string with ===, by with eqAnyCase
