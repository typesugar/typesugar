// ContractBlock: `ensures:` binds `result`, undeclared as written. From
// packages/transformer/tests/check-build-agreement.test.ts.
import "@typesugar/contracts/syntax";

export function half(n: number): { value: number } {
  requires: { n >= 0; }
  ensures: { result./*!TS2551*/valu >= 0; }
  return { value: n / 2 };
}

// A callback given to one of the result's own methods has its type from it.
export function halves(ns: readonly number[]): { value: number }[] {
  ensures: { result.every((half) => half.value >= 0); }
  ensures: { result.every((half) => half./*!TS2339*/size >= 0); }
  return ns.map((n) => ({ value: Math.abs(n) / 2 }));
}

// The same where the class has a member `result`, which TypeScript suggests
// (TS2663). In `requires:` there is no result.

export class Counter {
  result = 1;
  next(n: number): number {
    requires: { /*!TS2663*/result > n; }
    ensures: { result > n; }
    return n + this.result;
  }
}
