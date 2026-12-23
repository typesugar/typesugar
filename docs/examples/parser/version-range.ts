//! Version Ranges
//! A grammar checked by the build, and errors that say where the input went wrong

import "typesugar/required";
import { grammar, ParseError } from "@typesugar/parser";

// 👀 Check JS Output: the grammar becomes a parser, and nothing interprets the grammar at runtime
const range = grammar`
  range   = op? version
  op      = "^" | "~" | ">=" | "<="
  version = number "." number "." number
  number  = "0" | '1'..'9' '0'..'9'*
`;

for (const input of ["^1.2.3", "~0.10.0", "1.02.3"]) {
  try {
    range.parseAll(input);
    console.log(`${input}: ok`);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    console.log(`${input}: expected ${e.expected} at column ${e.col}`);
  }
}
// ^1.2.3: ok
// ~0.10.0: ok
// 1.02.3: expected "." at column 4

// Try: misspell `number` as `numbr` in the version rule, and the build fails with
// "Undefined rule 'numbr' referenced in 'version'"
