// A `match` chain as an argument or property. The default check hides tsc's
// error on the chain, and with it the next error in the same call or literal.
import { match } from "@typesugar/std";

type S = { kind: "circle"; r: number } | { kind: "sq"; s: string };
declare const s: S;
declare function f(a: string, b: number): void;

f(match(s).case({ kind: "sq", s: name }).then(name).else("x"), 1);
f(match(s).case({ kind: "sq", s: name }).then(name).else("x"), /*!TS2345@expanded*/"bad");
export const /*!TS2741@expanded*/missing: { p: string; q: number } = { p: match(s).case({ kind: "sq", s: name }).then(name).else("x") };
export const /*!TS2322*/wrong: number = match(s).case({ kind: "sq", s: name }).then(name).else("x");
