/**
 * @module @typesugar/validate/types
 */

/**
 * One problem with a checked value. It is an issue of Standard Schema as it stands.
 */
export interface ValidationError {
  /** The keys that lead to the value: `["address", "zipCode"]`, or `[]` for the checked value itself. */
  readonly path: readonly PropertyKey[];
  /** What is wrong with it. */
  readonly message: string;
}

/** A path as text: `$.tags[1].n` for `["tags", 1, "n"]`, and `$` for the checked value itself. */
export function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((text, key) => {
    if (typeof key === "string") {
      return /^[A-Za-z_$][\w$]*$/.test(key) ? `${text}.${key}` : `${text}[${JSON.stringify(key)}]`;
    }
    return `${text}[${String(key)}]`;
  }, "$");
}
