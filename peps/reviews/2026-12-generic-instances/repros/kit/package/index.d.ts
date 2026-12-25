export type {} from "./instances.js";
export type { Eq } from "@typesugar/std";
// An instance without a tag, as in a library built before the tag was needed.
import type { Eq } from "@typesugar/std";
export interface Item { name: string }
export declare const eqItem: Eq<Item>;
