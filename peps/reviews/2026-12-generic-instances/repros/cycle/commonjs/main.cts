// The proposed output, compiled to CommonJS: a part that isn't ready is `undefined` there, not an error, so it is kept.
import type { Eq } from "@typesugar/std";
import parts = require("./parts.cjs");
var eqSet_eqCi: Eq<Set<string>> | undefined;
export function same(a: Set<string>, b: Set<string>): boolean { return (eqSet_eqCi ??= eqSet(parts.eqCi)).equals(a, b); }
export function eqSet<A>(E: Eq<A>): Eq<Set<A>> {
  const equals = (a: Set<A>, b: Set<A>) => a.size === b.size && [...a].every((x) => [...b].some((y) => E.equals(x, y)));
  return { equals, notEquals: (a, b) => !equals(a, b) };
}
