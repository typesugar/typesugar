import type * as ts from "typescript";
import { declaringFiles } from "@typesugar/core";

/**
 * Is every declaration of `prop` in a default lib file (`lib.*.d.ts`)? Asked
 * of the program when there is one: a lib file's `/// <reference
 * no-default-lib="true"/>` (`hasNoDefaultLib`) is not something every
 * TypeScript version's lib files carry.
 */
export function isDefaultLibMember(prop: ts.Symbol, program?: ts.Program): boolean {
  const files = declaringFiles(prop);
  return (
    files.length > 0 &&
    files.every((f) => program?.isSourceFileDefaultLibrary(f) || f.hasNoDefaultLib)
  );
}
