/** How a member is written after a value. Without imports: `@typesugar/validate` uses it at run time. */

/** Is `name` an ASCII identifier, which needs no quotes after a dot? */
export function isPlainIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

/** The step to a member: `.name`, or `["zip-code"]`. */
export function memberLabel(name: string): string {
  return isPlainIdentifier(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
}
