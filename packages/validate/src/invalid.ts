import { Invalid } from "@typesugar/fp";
import { unsafeFromArray } from "@typesugar/fp/data/nonempty-list";
import type { Checked, ValidationError } from "./types.js";

/** The result for a value that a schema refuses. Where it gives no error, it says only that the value is wrong. */
export function invalid(errors: readonly ValidationError[]): Checked<never> {
  const all = errors.length > 0 ? errors : [{ path: [], message: "Validation failed" }];
  return Invalid(unsafeFromArray(all));
}
