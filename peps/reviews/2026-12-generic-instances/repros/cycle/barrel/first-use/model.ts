import { eqSet, eqString, type Eq } from "./barrel.js";
var eqSet_eqString: Eq<Set<string>> | undefined;
export interface P { tags: Set<string> }
export namespace P {
  export const Eq = { equals: (a: P, b: P): boolean => (eqSet_eqString ??= eqSet(eqString)).equals(a.tags, b.tags) };
}
