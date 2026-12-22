/**
 * Activation marker (PEP-052) — import this module to activate `Fractional`
 * METHOD syntax (`a.div(b)`) in the importing file. Additive: it introduces
 * a method name without redefining any native operator.
 *
 * ```ts
 * import "@typesugar/std/syntax/fractional";
 * ```
 *
 * For the louder operator form (`a / b`), import
 * `@typesugar/std/syntax/fractional/ops`.
 * The marker is carried by the `@syntax-methods` JSDoc on the exported constant
 * (a real declaration, so it survives `.d.ts` generation).
 *
 * @syntax-methods Fractional
 */
export const __typesugar_syntax_methods_Fractional = true;

// The typeclass the tag names, resolved in this module (PEP-060 item 13).
export type { Fractional } from "../typeclasses/index.js";
