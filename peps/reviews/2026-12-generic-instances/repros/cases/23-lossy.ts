import "typesugar/required";
import type { Debug, Json } from "typesugar";
/** @derive(Debug, Json) */
export interface P { tags: Set<string> }
const p: P = { tags: new Set(["a"]) };
export const debug = P.Debug.debug(p);
export const text = JSON.stringify(P.Json.toJson(p));
export const back = P.Json.fromJson(JSON.parse(text));
export const isSet = back.tags instanceof Set;
