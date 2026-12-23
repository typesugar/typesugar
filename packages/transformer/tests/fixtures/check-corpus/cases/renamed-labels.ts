// LabelImport, ComprehensionBlock, ContractBlock: labels imported under other
// names (PEP-066 §6). This file must not contain any label's own name followed
// by a colon, comments included, so a rule that searches the text for one fails.
import { seq as go } from "@typesugar/std/syntax/do";
import { requires as pre } from "@typesugar/contracts/syntax";

go: {
  x << [1, 2, 3];
  y << [x];
}
yield: {
  x + y;
}

export function half(n: number): number {
  pre: {
    n >= 0;
  }
  const /*!TS2322*/wrong: string = n;
  return wrong.length + n / 2;
}
