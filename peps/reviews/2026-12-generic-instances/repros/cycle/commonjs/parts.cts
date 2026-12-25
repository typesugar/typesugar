// Calls a function of the file that imports it, before its own `eqCi` has a value.
import type { Eq } from "@typesugar/std";
import main = require("./main.cjs");
export const early = attempt(() => main.same(new Set(["a"]), new Set(["A"])));
export const eqCi: Eq<string> = { equals: (a, b) => a.toLowerCase() === b.toLowerCase(), notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase() };
export function attempt(f: () => boolean): string { try { return String(f()); } catch (e) { return (e as Error).name; } }
