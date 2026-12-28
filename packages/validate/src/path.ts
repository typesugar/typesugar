import { memberLabel } from "@typesugar/macros/runtime";

/** A path as text: `$.tags[1].n` for `["tags", 1, "n"]`, and `$` for the checked value itself. */
export function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>(
    (text, key) => text + (typeof key === "string" ? memberLabel(key) : `[${String(key)}]`),
    "$"
  );
}
