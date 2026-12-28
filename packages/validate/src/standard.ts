import type { StandardSchemaV1 } from "@standard-schema/spec";
import { isInvalid } from "@typesugar/fp";
import { toArray } from "@typesugar/fp/data/nonempty-list";
import type { Checked } from "./types.js";

/**
 * What `validate<T>()` gives: a function that checks a value, and also a
 * [Standard Schema](https://standardschema.dev), so a router or a form library takes it.
 */
export interface StandardValidator<A> extends StandardSchemaV1<A, A> {
  (value: unknown): Checked<A>;
}

/** Makes a checking function a Standard Schema too. The output of `validate<T>()` calls it. */
export function asStandard<A>(check: (value: unknown) => Checked<A>): StandardValidator<A> {
  const validate = (value: unknown): StandardSchemaV1.Result<A> => {
    const result = check(value);
    return isInvalid(result) ? { issues: toArray(result.error) } : { value: result.value };
  };
  return Object.assign(check, {
    "~standard": { version: 1, vendor: "typesugar", validate } as const,
  });
}
