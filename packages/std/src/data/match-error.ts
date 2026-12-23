/**
 * Runtime error thrown when a match expression is non-exhaustive and no
 * arm matches the scrutinee value. Acts as a safety net for cases the
 * type system cannot fully verify at compile time.
 *
 * @example
 * ```typescript
 * try {
 *   match(value).case("a").then(1) // no .else() — throws at runtime if value !== "a"
 * } catch (e) {
 *   if (e instanceof MatchError) {
 *     console.log(e.value); // the unmatched value
 *   }
 * }
 * ```
 */
export class MatchError extends Error {
  readonly value: unknown;

  constructor(value: unknown) {
    let display: string;
    if (typeof value === "string") {
      display = `"${value}"`;
    } else if (typeof value === "object" && value !== null) {
      try {
        display = JSON.stringify(value);
      } catch {
        try {
          display = String(value);
        } catch {
          // An object without a prototype has no toString.
          display = Object.prototype.toString.call(value);
        }
      }
    } else {
      display = String(value);
    }
    super(`Non-exhaustive match: no pattern matched value ${display}`);
    this.name = "MatchError";
    this.value = value;
    Object.setPrototypeOf(this, MatchError.prototype);
  }

  /**
   * Throw a `MatchError` for `value`. Expression-position form used by
   * macro-generated code (`cond ? handler(v) : MatchError.throw(v)`).
   */
  static throw(value: unknown): never {
    throw new MatchError(value);
  }
}
