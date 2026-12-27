import type { StandardSchemaV1 } from "@standard-schema/spec";
import { isInvalid, type ValidatedNel } from "@typesugar/fp";
import { errorsOf } from "./errors.js";
import type { ValidationError } from "./types.js";

/**
 * What `validate<T>()` gives: a function that checks a value, and also a
 * [Standard Schema](https://standardschema.dev), so a router or a form library takes it.
 */
export interface StandardValidator<A> extends StandardSchemaV1<A, A> {
  (value: unknown): ValidatedNel<ValidationError, A>;
}

/** Makes a checking function a Standard Schema too. The output of `validate<T>()` calls it. */
export function asStandard<A>(
  check: (value: unknown) => ValidatedNel<ValidationError, A>
): StandardValidator<A> {
  const validate = (value: unknown): StandardSchemaV1.Result<A> => {
    const result = check(value);
    return isInvalid(result) ? { issues: errorsOf(result) } : { value: result.value };
  };
  return Object.assign(check, {
    "~standard": { version: 1, vendor: "typesugar", validate } as const,
  });
}
