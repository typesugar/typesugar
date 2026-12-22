//! @typeclass
//! Typeclasses, instances, and generic functions

import "typesugar/required";
import { summon, implicit } from "typesugar";
import type { Show } from "typesugar";

// @typeclass uses JSDoc syntax — /** @typeclass */ on interface, /** @impl TC<T> */ on instances
// 👀 Check JS Output to see the zero-cost compilation — generated registry and summon() resolution!

/** @typeclass */
interface Pretty<A> {
  pretty(value: A): string;
}

/** @impl Pretty<number> */
const prettyNumber: Pretty<number> = {
  pretty: (n) => String(n),
};

/** @impl Pretty<string> */
const prettyString: Pretty<string> = {
  pretty: (s) => `"${s}"`,
};

// summon() gets a specific instance at compile time
const prettyN = summon<Pretty<number>>();
console.log("summon<Pretty<number>>().pretty(42):", prettyN.pretty(42));

// implicit() enables generic functions — instance resolved at each call site
function pretty<A>(value: A, P: Pretty<A> = implicit()): string {
  return P.pretty(value);
}

// Each call resolves to the correct instance automatically:
console.log("pretty(42):", pretty(42));
console.log('pretty("hi"):', pretty("hello"));

// Your own types: @derive generates an instance from the type's structure, for
// a typeclass whose module registers a derivation (std's Show does; Pretty
// above has none, so its instances are written by hand).
// (for a type from a library, declare it once: export const showFeature = derived<Show<Feature>>())
/** @derive(Show) */
interface Point { x: number; y: number; }

function show<A>(value: A, S: Show<A> = implicit()): string {
  return S.show(value);
}

console.log("show(point):", show({ x: 1, y: 2 } as Point));

// Try: add a z field to Point and watch the derived show expand
