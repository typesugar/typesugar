/**
 * The `match:` label (PEP-066 §6): the statement form of pattern matching.
 * Import it with the module (all its labels, under their own names) or by
 * name (`import { match as m } from "@typesugar/std/syntax/match"`):
 *
 * ```ts
 * import "@typesugar/std/syntax/match";
 *
 * match: switch (geom.type) {
 *   case "Point": ...; break;
 *   case "LineString": ...; break;
 * }
 * ```
 *
 * Without this import the label is an ordinary JavaScript label on a plain
 * switch and the transformer warns (TS9224). The marker has nothing to run,
 * so the transformer removes this import from its output (no runtime import
 * of `@typesugar/std`). The marker is carried by the `@syntax-labels` JSDoc
 * tag on the exported constant (a real declaration, so it survives `.d.ts`
 * generation).
 *
 * @syntax-labels matchSwitch
 */
export const __typesugar_syntax_labels_match = true;

/**
 * `match: switch (x) { ... }` (the matchSwitch macro). The value only names
 * the label for imports; the transformer consumes the label and removes its
 * import from the output.
 */
export const match: { readonly __typesugarLabel: "match" } = Object.freeze({
  __typesugarLabel: "match",
});
