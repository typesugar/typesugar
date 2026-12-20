/**
 * Activation marker (PEP-052) — import this module to activate `Show`
 * METHOD syntax (`a.show()`) in the importing file. Additive: it introduces
 * a method name without redefining any native operator. `Show` has no
 * operator form.
 *
 * ```ts
 * import "@typesugar/std/syntax/show";
 * ```
 *
 * The marker is carried by the `@syntax-methods` JSDoc on the exported constant
 * (a real declaration, so it survives `.d.ts` generation).
 *
 * @syntax-methods Show
 */
export const __typesugar_syntax_methods_Show = true;

// The typeclass the tag names, resolved in this module (PEP-060 item 13).
export type { Show } from "../typeclasses/index.js";
