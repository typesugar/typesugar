import { eqSet, type Eq } from "@typesugar/std";
import { eqCi } from "./parts.js";
var eqSet_eqCi: Eq<Set<string>> | undefined;
export function same(a: Set<string>, b: Set<string>): boolean { return (eqSet_eqCi ??= eqSet(eqCi)).equals(a, b); }
