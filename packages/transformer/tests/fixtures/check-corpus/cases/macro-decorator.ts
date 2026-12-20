// MacroDecorator: a macro decorator on an interface (TS1206 in plain
// TypeScript) is expanded away; a decorator that is not a macro is still
// an error.
import { derive, Eq } from "typesugar";

@derive(Eq)
export interface Pair {
  a: number;
  b: number;
}
export const same = Pair.Eq.equals({ a: 1, b: 2 }, { a: 1, b: 2 });

declare function notAMacro(target: unknown): void;
/*!TS1206*/@notAMacro
export interface Other {
  a: number;
}
