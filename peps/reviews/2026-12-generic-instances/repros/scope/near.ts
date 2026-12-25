// Exports that a file gets when it imports `helper`.
import type { Eq } from "@typesugar/std";
export const helper = 1;
export interface Case<A> { value: A }
export interface Color2 { r: number }
/** @impl */ export declare const eqTags: Eq<Set<string>>;
/** @impl */ export declare const eqCaseOfNumber: Eq<Case<number>>;
