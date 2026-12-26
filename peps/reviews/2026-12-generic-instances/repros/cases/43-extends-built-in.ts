import "typesugar/required";
import type { Eq, Clone, Hash, Debug } from "@typesugar/std";
/** @derive(Eq, Clone, Debug) */
export interface Tags extends Set<string> {}
/** @derive(Eq) */
export interface Loop extends Map<string, Loop> {}
/** @derive(Eq) */
export interface Names extends Array<string> {}
/** @derive(Eq) */
export interface Stamp extends Date { label: string }
/** @derive(Eq) */
export class Bag extends Set<string> { label = "x" }
/** @derive(Eq) */
export type Tags2 = Set<string>;
/** @derive(Eq) */
export type Mixed = Set<string> & { label: string };
console.log("tags", Tags.Eq.equals(new Set(["a"]), new Set(["b"])));
