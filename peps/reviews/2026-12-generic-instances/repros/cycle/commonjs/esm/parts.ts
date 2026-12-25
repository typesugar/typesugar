import type { Eq } from "@typesugar/std";
import { same } from "./main.js";
export const early = attempt(() => same(new Set(["a"]), new Set(["A"])));
export const eqCi: Eq<string> = { equals: (a, b) => a.toLowerCase() === b.toLowerCase(), notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase() };
export function attempt(f: () => boolean): string { try { return String(f()); } catch (e) { return (e as Error).name; } }
