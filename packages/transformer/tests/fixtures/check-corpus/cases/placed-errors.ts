// Errors that are easy to lose or misplace in a file that the macros rewrite: on code without a name
// or a literal, on one of several names, and on a name that is only written or only names itself.
import { comptime, staticAssert } from "typesugar";

export const size = comptime(() => 3);

export function stop(): number {
  /*!TS2322*/return;
}

export class Shape {
  constructor(
    name: string,
    /*!TS2322*/public readonly sides: number = "three"
  ) {
    void name;
  }
}

export interface Modules {
  load(
    from: import(/*!TS2307*/"./missing.js").From
  ): import(/*!TS2307*/"./missing.js").To;
}

const three = 3, /*!TS6133*/four = 4;
const two = 2, one = 1;
staticAssert(two + one === three);

export function names(): void {
  let /*!TS6133*/written = 1;
  written = 2;
  function /*!TS6133*/itself(): void {
    itself();
  }
}
