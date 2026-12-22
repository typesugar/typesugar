// ContractBlock: `ensures:` binds `result`, undeclared as written. From
// packages/transformer/tests/check-build-agreement.test.ts.
import "@typesugar/contracts/syntax";

export function half(n: number): { value: number } {
  requires: { n >= 0; }
  ensures: { result./*!TS2551*/valu >= 0; }
  return { value: n / 2 };
}
