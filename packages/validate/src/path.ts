/** Paths as text. Without imports: the macros and the run-time entry both read it. */

/** Is `name` an ASCII identifier, which needs no quotes after a dot? */
export function isPlainIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

/** The step to a member: `.name`, or `["zip-code"]`. */
export function memberLabel(name: string): string {
  return isPlainIdentifier(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
}

/** A path as text: `$.tags[1].n` for `["tags", 1, "n"]`, and `$` for the checked value itself. */
export function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>(
    (text, key) => text + (typeof key === "string" ? memberLabel(key) : `[${String(key)}]`),
    "$"
  );
}
