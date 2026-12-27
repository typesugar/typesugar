import type { List, NonEmptyList } from "@typesugar/fp";
import { formatPath } from "./path.js";
import type { ValidationError } from "./types.js";

/** Thrown by `assert<T>()`, `assertType<T>()` and `parse`, with every problem found. */
export class ValidationFailedError extends Error {
  override readonly name = "ValidationFailedError";
  readonly errors: readonly ValidationError[];

  constructor(errors: readonly ValidationError[]) {
    super(
      `Validation failed: ${errors.map((e) => `${formatPath(e.path)}: ${e.message}`).join("; ")}`
    );
    this.errors = errors;
  }
}

/** The problems as an array. fp's `NEL.toArray` would bring all functions of `NEL` into a browser's bundle. */
export function errorsOf({ error }: { error: NonEmptyList<ValidationError> }): ValidationError[] {
  const errors: ValidationError[] = [];
  for (let e: List<ValidationError> = error; e !== null; e = e.tail) errors.push(e.head);
  return errors;
}
