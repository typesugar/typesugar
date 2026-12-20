// MacroDecorator: a macro decorator on an interface or a function (TS1206
// in plain TypeScript) is expanded away; a decorator that is not a macro is
// still an error.
import { derive, Eq, tailrec } from "typesugar";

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

export function sumTo(n: number): number {
  @tailrec
  function go(i: number, acc: number): number {
    if (i > n) return acc;
    return go(i + 1, acc + i);
  }
  return go(1, 0);
}
