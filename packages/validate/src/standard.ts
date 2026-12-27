import type { StandardSchemaV1 } from "@standard-schema/spec";
import { type List, type ValidatedNel, isValid } from "@typesugar/fp";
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
    if (isValid(result)) return { value: result.value };
    const issues: ValidationError[] = [];
    for (let e: List<ValidationError> = result.error; e !== null; e = e.tail) issues.push(e.head);
    return { issues };
  };
  return Object.assign(check, {
    "~standard": { version: 1, vendor: "typesugar", validate } as const,
  });
}
