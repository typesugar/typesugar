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
