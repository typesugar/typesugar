/**
 * Activation marker (PEP-052) — import this module to activate `Numeric`
 * OPERATOR syntax (`a + b`, `a - b`, `a * b`, `a / b`, `a ** b`) in the
 * importing file. This redefines native primitive operators, so it is a
 * separate, louder opt-in than the method form. Importing operators implies
 * methods (tier 3 ⊇ tier 2).
 *
 * ```ts
 * import "@typesugar/std/syntax/numeric/ops";
 * ```
 *
 * The activation is carried by the `@syntax-operators` JSDoc tag on the exported
 * marker constant below (attached to a real declaration so it survives `.d.ts`
 * generation — bundlers strip comments on bare `export {}`).
 *
 * @syntax-operators Numeric
 */
export const __typesugar_syntax_operators_Numeric = true;

// The typeclass the tag names, resolved in this module (PEP-060 item 13).
export type { Numeric } from "../../typeclasses/index.js";
